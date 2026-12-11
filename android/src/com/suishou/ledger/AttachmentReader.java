package com.suishou.ledger;

import android.content.ContentResolver;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ImageDecoder;
import android.graphics.pdf.PdfRenderer;
import android.net.Uri;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import android.util.Base64;
import android.util.Xml;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParser;
import org.xmlpull.v1.XmlPullParserException;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

final class AttachmentReader {
    private static final int FILE_BYTES = 18 * 1024 * 1024;
    private static final int TEXT_CHARS = 44_000;
    private static final int XML_BYTES = 2 * 1024 * 1024;
    private static final int IMAGE_EDGE = 1750;
    private static final int JPEG_BYTES = 80 * 1024;
    private static final int PDF_PAGES = 5;

    private AttachmentReader() {}

    static JSONObject read(Context context, Uri uri, String filename, boolean photo) throws IOException {
        ContentResolver resolver = context.getContentResolver();
        String mime = resolver.getType(uri);
        String name = cleanName(filename, photo ? "相册图片" : "账单文件");
        String suffix = name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        boolean image = photo || (mime != null && mime.startsWith("image/"))
                || suffix.matches("jpe?g|png|webp|gif|bmp|heic|heif|avif");
        try (InputStream source = resolver.openInputStream(uri)) {
            if (source == null) throw new AttachmentException("附件无法读取。");
            if (image) return imageFile(name, readBytes(source, FILE_BYTES));
            if ("pdf".equals(suffix) || "application/pdf".equals(mime)) {
                return pdfFile(context, name, readBytes(source, FILE_BYTES));
            }
            if ("xlsx".equals(suffix) || "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet".equals(mime)) {
                return textFile(name, workbook(context, readBytes(source, FILE_BYTES)));
            }
            if (suffix.matches("csv|tsv|txt|json|ofx|qif") || (mime != null && mime.startsWith("text/"))
                    || "application/json".equals(mime)) {
                return textFile(name, decodeText(readBytes(source, TEXT_CHARS * 4)));
            }
            throw new AttachmentException("请选择支持的账单文件：CSV、TXT、JSON、XLSX 或 PDF。图片可通过相册选取。");
        } catch (JSONException error) {
            throw new IOException("Could not represent attachment", error);
        }
    }

    static String cleanName(String name, String defaultName) {
        String cleaned = name == null ? "" : name.replaceAll("[\\p{Cntrl}\\p{Cf}/\\\\]", " ").trim();
        if (cleaned.isEmpty()) return defaultName;
        return cleaned.substring(0, Math.min(180, cleaned.length()));
    }

    private static byte[] readBytes(InputStream source, int max) throws IOException {
        try (ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int count;
            while ((count = source.read(buffer)) != -1) {
                if (output.size() + count > max) throw new AttachmentException("附件过大，请拆分后再选取。");
                output.write(buffer, 0, count);
            }
            return output.toByteArray();
        }
    }

    private static String decodeText(byte[] bytes) throws AttachmentException {
        String text;
        if (bytes.length >= 2 && ((bytes[0] == (byte) 0xff && bytes[1] == (byte) 0xfe)
                || (bytes[0] == (byte) 0xfe && bytes[1] == (byte) 0xff))) {
            text = new String(bytes, StandardCharsets.UTF_16);
        } else {
            try {
                text = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString();
            } catch (CharacterCodingException error) {
                try {
                    text = Charset.forName("GB18030").newDecoder().decode(ByteBuffer.wrap(bytes)).toString();
                } catch (CharacterCodingException badEncoding) {
                    throw new AttachmentException("无法识别账单文件编码，请以 UTF-8 保存后重试。");
                }
            }
        }
        if (text.indexOf('\0') != -1) throw new AttachmentException("文件内容不是可读取的账单文本。");
        return text.replaceFirst("^\uFEFF", "");
    }

    private static JSONObject textFile(String name, String text) throws JSONException, AttachmentException {
        if (text.trim().isEmpty()) throw new AttachmentException("账单文件为空。");
        if (text.length() > TEXT_CHARS) throw new AttachmentException("账单内容过长，请按日期拆分文件。");
        return new JSONObject().put("name", name).put("kind", "document").put("text", text);
    }

    private static JSONObject imageFile(String name, byte[] bytes) throws IOException, JSONException {
        Bitmap bitmap;
        if (Build.VERSION.SDK_INT >= 28) {
            bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(bytes)), (decoder, info, source) -> {
                int width = info.getSize().getWidth();
                int height = info.getSize().getHeight();
                float ratio = Math.min(1f, (float) IMAGE_EDGE / Math.max(width, height));
                decoder.setTargetSize(Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio)));
                decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
            });
        } else {
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
            options.inJustDecodeBounds = false;
            options.inSampleSize = 1;
            while (Math.max(options.outWidth, options.outHeight) / options.inSampleSize > IMAGE_EDGE * 1.4f) {
                options.inSampleSize *= 2;
            }
            bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        }
        if (bitmap == null) throw new AttachmentException("图片格式无法读取，请尝试 JPEG 或 PNG。");
        try {
            JSONObject image;
            if (bitmap.hasAlpha()) {
                Bitmap opaque = Bitmap.createBitmap(bitmap.getWidth(), bitmap.getHeight(), Bitmap.Config.ARGB_8888);
                try {
                    Canvas canvas = new Canvas(opaque);
                    canvas.drawColor(Color.WHITE);
                    canvas.drawBitmap(bitmap, 0, 0, null);
                    image = imagePart(opaque, "相册图片");
                } finally {
                    opaque.recycle();
                }
            } else {
                image = imagePart(bitmap, "相册图片");
            }
            JSONArray images = new JSONArray().put(image);
            return new JSONObject().put("name", name).put("kind", "image").put("images", images);
        } finally {
            bitmap.recycle();
        }
    }

    private static JSONObject imagePart(Bitmap bitmap, String label) throws JSONException, AttachmentException {
        Bitmap current = bitmap;
        try (ByteArrayOutputStream compressed = new ByteArrayOutputStream()) {
            for (int attempt = 0; attempt < 4; attempt++) {
                for (int quality : new int[] {84, 74, 62, 50}) {
                    compressed.reset();
                    current.compress(Bitmap.CompressFormat.JPEG, quality, compressed);
                    if (compressed.size() > 0 && compressed.size() <= JPEG_BYTES) {
                        String url = "data:image/jpeg;base64," + Base64.encodeToString(compressed.toByteArray(), Base64.NO_WRAP);
                        return new JSONObject().put("url", url).put("label", label);
                    }
                }
                Bitmap smaller = Bitmap.createScaledBitmap(current, Math.max(1, Math.round(current.getWidth() * .78f)),
                        Math.max(1, Math.round(current.getHeight() * .78f)), true);
                if (current != bitmap && smaller != current) current.recycle();
                current = smaller;
            }
        } catch (IOException error) {
            throw new AttachmentException("图片处理未完成。");
        } finally {
            if (current != bitmap) current.recycle();
        }
        throw new AttachmentException("图片太复杂，请裁剪到票据区域后再试。");
    }

    private static File cacheFile(Context context, byte[] bytes) throws IOException {
        File file = File.createTempFile("ledger-attachment-", ".cache", context.getCacheDir());
        try (FileOutputStream destination = new FileOutputStream(file)) {
            destination.write(bytes);
            return file;
        } catch (IOException error) {
            file.delete();
            throw error;
        }
    }

    private static JSONObject pdfFile(Context context, String name, byte[] bytes) throws IOException, JSONException {
        File file = cacheFile(context, bytes);
        try (ParcelFileDescriptor descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
             PdfRenderer renderer = new PdfRenderer(descriptor)) {
            int count = renderer.getPageCount();
            if (count < 1 || count > PDF_PAGES) throw new AttachmentException("单个 PDF 最多支持 5 页，请拆分后再选取。");
            JSONArray images = new JSONArray();
            for (int index = 0; index < count; index++) {
                try (PdfRenderer.Page page = renderer.openPage(index)) {
                    float ratio = (float) IMAGE_EDGE / Math.max(page.getWidth(), page.getHeight());
                    Bitmap bitmap = Bitmap.createBitmap(Math.max(1, Math.round(page.getWidth() * ratio)),
                            Math.max(1, Math.round(page.getHeight() * ratio)), Bitmap.Config.ARGB_8888);
                    try {
                        bitmap.eraseColor(Color.WHITE);
                        page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                        images.put(imagePart(bitmap, "PDF 第 " + (index + 1) + " 页"));
                    } finally {
                        bitmap.recycle();
                    }
                }
            }
            return new JSONObject().put("name", name).put("kind", "document").put("images", images);
        } catch (SecurityException error) {
            throw new AttachmentException("无法打开受密码保护的 PDF，请先移除保护。");
        } finally {
            file.delete();
        }
    }

    private static String workbook(Context context, byte[] bytes) throws IOException {
        File file = cacheFile(context, bytes);
        try (ZipFile zip = new ZipFile(file)) {
            List<String> shared = sharedStrings(parser(zip, "xl/sharedStrings.xml"));
            List<Boolean> dates = dateStyles(parser(zip, "xl/styles.xml"));
            boolean start1904 = date1904(parser(zip, "xl/workbook.xml"));
            List<String> sheets = new ArrayList<>();
            Enumeration<? extends ZipEntry> entries = zip.entries();
            while (entries.hasMoreElements()) {
                String name = entries.nextElement().getName();
                if (name.matches("xl/worksheets/sheet[0-9]{1,5}\\.xml")) sheets.add(name);
            }
            sheets.sort((a, b) -> Integer.compare(sheetIndex(a), sheetIndex(b)));
            if (sheets.isEmpty()) throw new AttachmentException("没有在 XLSX 文件中找到可读取的工作表。");
            if (sheets.size() > 12) throw new AttachmentException("工作表数量过多，请拆分账单后再选择。");
            StringBuilder result = new StringBuilder();
            for (String sheet : sheets) {
                result.append("\n工作表 ").append(sheetIndex(sheet)).append('\n');
                appendSheet(parser(zip, sheet), shared, dates, start1904, result);
            }
            return result.toString().trim();
        } catch (XmlPullParserException | NumberFormatException error) {
            throw new AttachmentException("无法解析 XLSX，请另存为 CSV 后重试。");
        } finally {
            file.delete();
        }
    }

    private static XmlPullParser parser(ZipFile zip, String name) throws IOException, XmlPullParserException {
        ZipEntry entry = zip.getEntry(name);
        if (entry == null) return null;
        try (InputStream content = zip.getInputStream(entry)) {
            byte[] data = readBytes(content, XML_BYTES);
            String xml = new String(data, StandardCharsets.UTF_8);
            if (xml.toUpperCase(Locale.ROOT).contains("<!DOCTYPE")) throw new AttachmentException("此工作表包含不支持的 XML 内容。");
            XmlPullParser parser = Xml.newPullParser();
            parser.setFeature(XmlPullParser.FEATURE_PROCESS_DOCDECL, false);
            parser.setInput(new ByteArrayInputStream(data), "UTF-8");
            return parser;
        }
    }

    private static List<String> sharedStrings(XmlPullParser parser) throws XmlPullParserException, IOException {
        List<String> strings = new ArrayList<>();
        if (parser == null) return strings;
        StringBuilder text = null;
        for (int tag = parser.next(); tag != XmlPullParser.END_DOCUMENT; tag = parser.next()) {
            String name = parser.getName();
            if (tag == XmlPullParser.START_TAG && "si".equals(name)) text = new StringBuilder();
            if (text != null && tag == XmlPullParser.START_TAG && "t".equals(name)) text.append(parser.nextText());
            if (text != null && tag == XmlPullParser.END_TAG && "si".equals(name)) {
                strings.add(text.toString());
                text = null;
            }
        }
        return strings;
    }

    private static List<Boolean> dateStyles(XmlPullParser parser) throws XmlPullParserException, IOException {
        List<Boolean> styles = new ArrayList<>();
        if (parser == null) return styles;
        Map<Integer, Boolean> formats = new HashMap<>();
        boolean inCellFormats = false;
        for (int tag = parser.next(); tag != XmlPullParser.END_DOCUMENT; tag = parser.next()) {
            String name = parser.getName();
            if (tag == XmlPullParser.START_TAG && "numFmt".equals(name)) {
                int id = Integer.parseInt(parser.getAttributeValue(null, "numFmtId"));
                String code = parser.getAttributeValue(null, "formatCode");
                String format = code == null ? "" : code.toLowerCase(Locale.ROOT).replaceAll("\"[^\"]*\"|\\\\.|\\[[^]]*\\]", "");
                formats.put(id, format.matches(".*[ydhms].*"));
            }
            if ("cellXfs".equals(name)) inCellFormats = tag == XmlPullParser.START_TAG;
            if (tag == XmlPullParser.START_TAG && inCellFormats && "xf".equals(name)) {
                String format = parser.getAttributeValue(null, "numFmtId");
                int id = format == null ? 0 : Integer.parseInt(format);
                styles.add(formats.getOrDefault(id, (id >= 14 && id <= 22) || (id >= 27 && id <= 36)
                        || (id >= 45 && id <= 47) || (id >= 50 && id <= 58)));
            }
        }
        return styles;
    }

    private static boolean date1904(XmlPullParser parser) throws XmlPullParserException, IOException {
        if (parser == null) return false;
        for (int tag = parser.next(); tag != XmlPullParser.END_DOCUMENT; tag = parser.next()) {
            if (tag == XmlPullParser.START_TAG && "workbookPr".equals(parser.getName())) {
                String value = parser.getAttributeValue(null, "date1904");
                return "1".equals(value) || "true".equalsIgnoreCase(value);
            }
        }
        return false;
    }

    private static int sheetIndex(String path) {
        return Integer.parseInt(path.substring(path.lastIndexOf("sheet") + 5, path.length() - 4));
    }

    private static int columnIndex(String reference) {
        int column = 0;
        if (reference == null) return -1;
        for (int index = 0; index < reference.length() && index < 4; index++) {
            char letter = reference.charAt(index);
            if (letter < 'A' || letter > 'Z') break;
            column = 26 * column + letter - 'A' + 1;
        }
        return column - 1;
    }

    private static void appendSheet(XmlPullParser parser, List<String> shared, List<Boolean> dates, boolean start1904,
                                    StringBuilder output) throws XmlPullParserException, IOException {
        if (parser == null) return;
        int previousColumn = -1;
        for (int tag = parser.next(); tag != XmlPullParser.END_DOCUMENT; tag = parser.next()) {
            String name = parser.getName();
            if (tag == XmlPullParser.END_TAG && "row".equals(name)) {
                if (previousColumn >= 0) output.append('\n');
                previousColumn = -1;
            }
            if (tag != XmlPullParser.START_TAG || !"c".equals(name)) continue;
            String type = parser.getAttributeValue(null, "t");
            String styleText = parser.getAttributeValue(null, "s");
            int style = styleText == null ? -1 : Integer.parseInt(styleText);
            int column = Math.max(previousColumn + 1, columnIndex(parser.getAttributeValue(null, "r")));
            StringBuilder value = new StringBuilder();
            int cellDepth = parser.getDepth();
            for (int item = parser.next(); item != XmlPullParser.END_DOCUMENT; item = parser.next()) {
                if (item == XmlPullParser.END_TAG && parser.getDepth() == cellDepth) break;
                if (item == XmlPullParser.START_TAG && ("v".equals(parser.getName()) || "t".equals(parser.getName()))) {
                    value.append(parser.nextText());
                }
            }
            if (value.length() == 0) continue;
            if (column > 120) throw new AttachmentException("工作表列数过多，请保留账单相关列后再试。");
            String text = value.toString();
            if ("s".equals(type)) {
                int index = Integer.parseInt(text);
                text = index >= 0 && index < shared.size() ? shared.get(index) : "";
            } else if ((type == null || "n".equals(type)) && style >= 0 && style < dates.size() && dates.get(style)) {
                text = excelDate(text, start1904);
            }
            for (int gap = previousColumn + 1; gap < column; gap++) {
                output.append('\t');
            }
            if (previousColumn >= 0) output.append('\t');
            output.append(text.replaceAll("[\\t\\r\\n]", " "));
            previousColumn = column;
            if (output.length() > TEXT_CHARS) throw new AttachmentException("表格过长，请按日期或工作表拆分。");
        }
    }

    private static String excelDate(String value, boolean start1904) {
        double serial;
        try { serial = Double.parseDouble(value); } catch (NumberFormatException invalid) { return value; }
        if (!Double.isFinite(serial) || serial < 1 || serial > 110_000) return value;
        long day = (long) serial;
        LocalDate origin = start1904 ? LocalDate.of(1904, 1, 1) : LocalDate.of(1899, 12, day < 60 ? 31 : 30);
        long seconds = Math.round((serial - day) * 86_400);
        LocalDate date = origin.plusDays(day + seconds / 86_400);
        return seconds % 86_400 == 0 ? date.toString() : date + " " + LocalTime.ofSecondOfDay(seconds % 86_400);
    }

    static final class AttachmentException extends IOException {
        AttachmentException(String message) { super(message); }
    }
}
