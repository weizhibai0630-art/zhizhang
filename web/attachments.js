(() => {
  'use strict';

  const textLimit = 44_000;
  const maxPhoto = 18 * 1024 * 1024;
  const maxJpeg = 100 * 1024;
  const targetJpeg = 80 * 1024;
  const maxFiles = 8;
  const maxImages = 8;
  const maxText = 55_000;
  const maxBytes = 900 * 1024;
  const textFilePattern = /\.(csv|tsv|txt|json|ofx|qif)$/i;
  const imageFilePattern = /\.(jpe?g|png|webp|gif|bmp|heic|heif|avif)$/i;
  const encoder = new TextEncoder();
  let serial = 0;
  let pending = null;
  let browserBusy = false;

  function cleanName(value) {
    return String(value ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 180) || '附件';
  }

  function toAttachment(id, value) {
    const kind = value?.kind;
    if (!['image', 'document'].includes(kind)) throw new Error('附件格式无法识别。');
    const file = { id, kind, name: cleanName(value.name) };
    if (typeof value.text === 'string' && value.text.trim() && value.text.length <= textLimit) file.text = value.text;
    if (Array.isArray(value.images) && value.images.length <= 5) {
      file.images = value.images.map((image) => {
        const url = image?.url;
        if (typeof url !== 'string' || url.length > Math.ceil(maxJpeg / 3) * 4 + 40
            || !/^data:image\/jpeg;base64,[a-z0-9+/]+={0,2}$/i.test(url)) {
          throw new Error('图片处理结果无效。');
        }
        return { url, label: cleanName(image.label) };
      });
    }
    if (!file.text && !file.images?.length) throw new Error('附件没有可分析的内容。');
    return file;
  }

  function attachmentIssue(files) {
    const chosen = files.filter((file) => !file.missing);
    if (chosen.length > maxFiles) return '每条消息最多添加 ' + maxFiles + ' 个附件。';
    let textChars = 0;
    let images = 0;
    let bytes = 0;
    for (const file of chosen) {
      if (file.text) {
        textChars += file.text.length;
        // Text data is JSON-encoded again inside each message part.
        bytes += encoder.encode(JSON.stringify(JSON.stringify({ name: file.name, data: file.text }))).length + 96;
      }
      for (const image of file.images ?? []) {
        images++;
        bytes += image.url.length + encoder.encode(JSON.stringify(image.label)).length + 128;
      }
    }
    if (textChars > maxText) return '附件文字总量过长，请拆分发送。';
    if (images > maxImages) return '图片和 PDF 页面合计最多 ' + maxImages + ' 张。';
    if (bytes > maxBytes) return '附件总量过大，请分次发送。';
    return '';
  }

  function addFile(selection, id, value) {
    const file = toAttachment(id, value);
    const issue = attachmentIssue([...selection.files, file]);
    if (issue) throw new Error(issue);
    selection.files.push(file);
  }

  window.ledgerAttachmentResult = (result) => {
    if (!pending || result?.id !== pending.id) return;
    const { id, limit, resolve, reject } = pending;
    pending = null;
    if (result.status === 'cancel') { resolve({ files: [], issues: [] }); return; }
    if (result.status !== 'success') { reject(new Error(result.message || '附件读取失败。')); return; }
    const issues = Array.isArray(result.issues) ? result.issues.filter((issue) => typeof issue === 'string').slice(0, maxFiles + 1) : [];
    const selection = { files: [], issues };
    const values = Array.isArray(result.files) ? result.files : result.file ? [result.file] : [];
    if (values.length > limit) issues.push('本次最多可添加 ' + limit + ' 个附件，超出部分未添加。');
    for (const [index, value] of values.slice(0, limit).entries()) {
      try {
        addFile(selection, id + '-' + (index + 1), value);
      } catch (error) {
        issues.push(cleanName(value?.name) + '：' + error.message);
      }
    }
    resolve(selection);
  };

  function nativePick(bridge, id, kind, limit) {
    return new Promise((resolve, reject) => {
      pending = { id, limit, resolve, reject };
      try {
        if (typeof bridge.pickAttachments === 'function') bridge.pickAttachments(id, kind, limit);
        else bridge.pickAttachment(id, kind);
      } catch {
        pending = null;
        reject(new Error('无法打开系统选择器。'));
      }
    });
  }

  function browserInput(kind, limit) {
    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.hidden = true;
      input.multiple = limit > 1;
      input.accept = kind === 'photo' ? 'image/*' : 'image/*,.csv,.tsv,.txt,.json,.ofx,.qif,text/plain,text/csv,application/json';
      const finish = (files) => { input.remove(); resolve(files); };
      input.addEventListener('change', () => finish(Array.from(input.files ?? [])), { once: true });
      input.addEventListener('cancel', () => finish([]), { once: true });
      document.body.append(input);
      try { input.click(); } catch {
        input.remove();
        reject(new Error('无法打开系统选择器。'));
      }
    });
  }

  async function browserImage(file) {
    if (!file.size || file.size > maxPhoto) throw new Error('图片过大或为空，请选择 18 MB 以内的图片。');
    let bitmap;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      throw new Error('无法读取这张图片，请尝试 JPEG 或 PNG。');
    }
    try {
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      let ratio = Math.min(1, 1750 / Math.max(bitmap.width, bitmap.height));
      for (let attempt = 0; attempt < 4; attempt += 1) {
        canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
        canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        for (const quality of [.84, .74, .62, .5]) {
          const url = canvas.toDataURL('image/jpeg', quality);
          if (url.length <= Math.ceil(targetJpeg / 3) * 4 + 24) return [{ url, label: '相册图片' }];
        }
        ratio *= .78;
      }
      throw new Error('图片太复杂，请裁剪到票据区域后再试。');
    } finally {
      bitmap.close();
    }
  }

  async function browserText(file) {
    if (!textFilePattern.test(file.name) && !/^text\/|^application\/json$/i.test(file.type)) {
      throw new Error('电脑预览支持 CSV、TXT 和 JSON 等文本账单。请在安卓应用中选用 PDF 或 XLSX。');
    }
    if (file.size > textLimit * 4) throw new Error('账单文件过大，请拆分后重试。');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const bom = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : '';
    let text;
    try { text = new TextDecoder(bom || 'utf-8', { fatal: true }).decode(bytes); }
    catch {
      try { text = new TextDecoder('gb18030', { fatal: true }).decode(bytes); }
      catch { throw new Error('无法识别账单编码，请以 UTF-8 保存后重试。'); }
    }
    if (text.includes('\0') || text.length > textLimit) throw new Error('账单内容无法读取或过长，请拆分后重试。');
    return text;
  }

  async function pickMany(kind, limit = maxFiles) {
    if (!['photo', 'file'].includes(kind)) throw new Error('未识别的附件来源。');
    if (!Number.isInteger(limit) || limit < 1 || limit > maxFiles) throw new Error('附件数量已达上限。');
    if (pending || browserBusy) throw new Error('另一个文件选择操作正在进行。');
    const id = `att-${Date.now()}-${++serial}`;
    const bridge = window.LedgerAndroid;
    if (typeof bridge?.pickAttachments === 'function' || typeof bridge?.pickAttachment === 'function') {
      return nativePick(bridge, id, kind, limit);
    }
    browserBusy = true;
    try {
      const selected = await browserInput(kind, limit);
      const selection = { files: [], issues: [] };
      if (selected.length > limit) selection.issues.push('本次最多可添加 ' + limit + ' 个附件，超出部分未添加。');
      for (const [index, file] of selected.slice(0, limit).entries()) {
        try {
          const image = kind === 'photo' || file.type.startsWith('image/') || imageFilePattern.test(file.name);
          const value = image ? { kind: 'image', name: file.name, images: await browserImage(file) }
            : { kind: 'document', name: file.name, text: await browserText(file) };
          addFile(selection, id + '-' + (index + 1), value);
        } catch (error) {
          selection.issues.push(cleanName(file.name) + '：' + error.message);
        }
      }
      return selection;
    } finally {
      browserBusy = false;
    }
  }

  async function pick(kind) {
    const { files, issues } = await pickMany(kind, 1);
    if (!files.length && issues.length) throw new Error(issues[0]);
    return files[0] ?? null;
  }

  window.LedgerAttachments = Object.freeze({ pick, pickMany, attachmentIssue, maxFiles });
})();
