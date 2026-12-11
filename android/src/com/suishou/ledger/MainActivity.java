package com.suishou.ledger;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

public final class MainActivity extends Activity {
    private static final String ASSET_HOST = "appassets.androidplatform.net";
    private static final String ASSET_PREFIX = "/assets/";
    private static final String ENTRY_PAGE = "https://" + ASSET_HOST + ASSET_PREFIX + "index.html";
    private static final Pattern ASSET_NAME = Pattern.compile("(?:[a-zA-Z0-9_-]+/)*[a-zA-Z0-9_-]+(?:\\.[a-zA-Z0-9_-]+)+");
    private static final String CONTENT_POLICY = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            + "img-src 'self' data:; connect-src 'none'; frame-src 'none'; frame-ancestors 'none'; "
            + "object-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'";
    private static final int EXPORT_DOCUMENT = 101;
    private static final int IMPORT_DOCUMENT = 102;
    private static final int PICK_PHOTO = 103;
    private static final int PICK_ATTACHMENT = 104;
    private static final int MAX_DOCUMENT_BYTES = 12 * 1024 * 1024;
    private static final int MAX_ATTACHMENTS = 8;
    private static final int MAX_ATTACHMENT_TEXT = 55_000;
    private static final int MAX_ATTACHMENT_IMAGES = 8;
    private static final int MAX_ATTACHMENT_BYTES = 900 * 1024;
    private static final int IME_COLLAPSED_DELAY_MS = 250;
    private static final int IME_REOPEN_DELAY_MS = 250;

    private FrameLayout frame;
    private View statusBackdrop;
    private WebView web;
    private AiTransport ai;
    private boolean pageReady;
    private boolean keyboardVisible;
    private boolean imeReportedVisible;
    private int keyboardInset;
    private boolean attemptedKeyboardRecovery;
    private final Runnable recoverKeyboard = this::recoverCollapsedKeyboard;
    private final Runnable reopenKeyboard = this::reopenCollapsedKeyboard;
    private boolean checkingBack;
    private boolean pickerOpen;
    private int pendingRequest;
    private String pendingFilename;
    private JSONObject deferredResult;
    private String pendingAttachmentId;
    private int pendingAttachmentLimit;
    private boolean pendingAttachmentBatch;
    private JSONObject deferredAttachment;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);

        if (state != null) {
            pendingRequest = state.getInt("request");
            pendingFilename = state.getString("filename");
            pendingAttachmentId = state.getString("attachmentId");
            pendingAttachmentLimit = state.getInt("attachmentLimit", 1);
            pendingAttachmentBatch = state.getBoolean("attachmentBatch");
            pickerOpen = pendingRequest != 0;
        }
        if (pendingRequest != EXPORT_DOCUMENT) {
            stagedExport().delete();
        }

        ai = new AiTransport(getApplicationContext(), result -> runOnUiThread(() -> sendBridgeResult("ledgerAIResult", result)));
        installWebView();
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        }
    }

    private void installWebView() {
        frame = new FrameLayout(this);
        statusBackdrop = new View(this);
        statusBackdrop.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        frame.addView(statusBackdrop, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, 0, Gravity.TOP));

        web = new WebView(this);
        web.setOnTouchListener((view, event) -> {
            if (event.getActionMasked() == MotionEvent.ACTION_DOWN && !imeReportedVisible) {
                attemptedKeyboardRecovery = false;
            }
            return false;
        });
        frame.addView(web, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        configureSystemBars();
        setContentView(frame);
        updateSystemAppearance();

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(false);
        disableAutomaticDarkening(settings);
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new BundledContentClient());
        web.addJavascriptInterface(new LedgerBridge(), "LedgerAndroid");
        web.loadUrl(ENTRY_PAGE);
    }

    @SuppressWarnings("deprecation")
    private void disableAutomaticDarkening(WebSettings settings) {
        if (Build.VERSION.SDK_INT >= 29) {
            frame.setForceDarkAllowed(false);
            web.setForceDarkAllowed(false);
            if (Build.VERSION.SDK_INT < 33) {
                settings.setForceDark(WebSettings.FORCE_DARK_OFF);
            }
        }
        if (Build.VERSION.SDK_INT >= 33) {
            settings.setAlgorithmicDarkeningAllowed(false);
        }
    }

    @SuppressWarnings("deprecation")
    private void configureSystemBars() {
        Window window = getWindow();
        if (Build.VERSION.SDK_INT >= 29) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }
        if (Build.VERSION.SDK_INT < 30) {
            return;
        }

        window.setDecorFitsSystemWindows(false);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        WindowManager.LayoutParams windowAttributes = window.getAttributes();
        windowAttributes.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        window.setAttributes(windowAttributes);

        frame.setOnApplyWindowInsetsListener((view, windowInsets) -> {
            Insets bars = windowInsets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            Insets keyboard = windowInsets.getInsets(WindowInsets.Type.ime());
            FrameLayout.LayoutParams webLayout = (FrameLayout.LayoutParams) web.getLayoutParams();
            int bottom = Math.max(bars.bottom, keyboard.bottom);
            if (webLayout.leftMargin != bars.left || webLayout.topMargin != bars.top
                    || webLayout.rightMargin != bars.right || webLayout.bottomMargin != bottom) {
                webLayout.setMargins(bars.left, bars.top, bars.right, bottom);
                web.setLayoutParams(webLayout);
            }
            FrameLayout.LayoutParams statusLayout = (FrameLayout.LayoutParams) statusBackdrop.getLayoutParams();
            if (statusLayout.height != bars.top) {
                statusLayout.height = bars.top;
                statusBackdrop.setLayoutParams(statusLayout);
            }
            imeReportedVisible = windowInsets.isVisible(WindowInsets.Type.ime());
            keyboardInset = keyboard.bottom;
            // Keep the composer in its resting layout while the keyboard region is collapsed.
            boolean visible = imeReportedVisible && keyboardInset != 1;
            if (keyboardVisible != visible) {
                keyboardVisible = visible;
                sendKeyboardVisibility();
            }
            frame.removeCallbacks(recoverKeyboard);
            if (imeReportedVisible && keyboardInset == 1 && !attemptedKeyboardRecovery) {
                frame.postDelayed(recoverKeyboard, IME_COLLAPSED_DELAY_MS);
            } else if (visible && keyboardInset > 1) {
                attemptedKeyboardRecovery = false;
            }
            return WindowInsets.CONSUMED;
        });
    }

    private boolean hasFocusedEditor() {
        return web != null && pageReady && !isFinishing() && !isDestroyed()
                && web.hasWindowFocus() && web.hasFocus() && web.onCheckIsTextEditor();
    }

    private void recoverCollapsedKeyboard() {
        if (Build.VERSION.SDK_INT < 30 || attemptedKeyboardRecovery || !imeReportedVisible
                || keyboardInset != 1 || !hasFocusedEditor()) {
            return;
        }
        WindowInsetsController controller = web.getWindowInsetsController();
        if (controller == null) {
            return;
        }
        // Some IMEs report themselves visible while providing only a one-pixel keyboard.
        attemptedKeyboardRecovery = true;
        controller.hide(WindowInsets.Type.ime());
        frame.postDelayed(reopenKeyboard, IME_REOPEN_DELAY_MS);
    }

    private void reopenCollapsedKeyboard() {
        if (Build.VERSION.SDK_INT < 30 || !hasFocusedEditor() || (keyboardVisible && keyboardInset > 1)) {
            return;
        }
        InputMethodManager input = getSystemService(InputMethodManager.class);
        WindowInsetsController controller = web.getWindowInsetsController();
        if (input != null && controller != null) {
            input.restartInput(web);
            controller.show(WindowInsets.Type.ime());
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (frame == null) {
            return;
        }
        if (hasFocus) {
            frame.requestApplyInsets();
        } else {
            cancelKeyboardRecovery();
            attemptedKeyboardRecovery = false;
        }
    }

    private void cancelKeyboardRecovery() {
        frame.removeCallbacks(recoverKeyboard);
        frame.removeCallbacks(reopenKeyboard);
    }

    @Override
    public void onConfigurationChanged(Configuration configuration) {
        getTheme().applyStyle(R.style.AppTheme, true);
        super.onConfigurationChanged(configuration);
        if (web != null) {
            updateSystemAppearance();
            frame.requestApplyInsets();
        }
    }

    @SuppressWarnings("deprecation")
    private void updateSystemAppearance() {
        int statusColor = getColor(R.color.status_background);
        int navigationColor = getColor(R.color.navigation_background);
        boolean dark = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                == Configuration.UI_MODE_NIGHT_YES;
        frame.setBackgroundColor(navigationColor);
        statusBackdrop.setBackgroundColor(statusColor);
        web.setBackgroundColor(getColor(R.color.content_background));

        Window window = getWindow();
        if (Build.VERSION.SDK_INT >= 30) {
            int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                controller.setSystemBarsAppearance(dark ? 0 : mask, mask);
            }
        } else {
            window.setStatusBarColor(statusColor);
            window.setNavigationBarColor(navigationColor);
            View decor = window.getDecorView();
            int mask = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            decor.setSystemUiVisibility((decor.getSystemUiVisibility() & ~mask) | (dark ? 0 : mask));
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        handleBack();
    }

    private void handleBack() {
        if (checkingBack || isFinishing()) {
            return;
        }
        cancelKeyboardRecovery();
        if (!pageReady) {
            finish();
            return;
        }
        checkingBack = true;
        web.evaluateJavascript("typeof window.appBack === 'function' && window.appBack() === true", response -> {
            checkingBack = false;
            if (!"true".equals(response)) {
                finish();
            }
        });
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        if (pickerOpen) {
            state.putInt("request", pendingRequest);
            state.putString("filename", pendingFilename);
            state.putString("attachmentId", pendingAttachmentId);
            state.putInt("attachmentLimit", pendingAttachmentLimit);
            state.putBoolean("attachmentBatch", pendingAttachmentBatch);
        }
    }

    @Override
    protected void onDestroy() {
        cancelKeyboardRecovery();
        ai.close();
        if (web != null) {
            web.removeJavascriptInterface("LedgerAndroid");
            ((FrameLayout) web.getParent()).removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    private final class BundledContentClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return !request.isForMainFrame() || !ENTRY_PAGE.equals(request.getUrl().toString());
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            String path = uri.getPath();
            if (!"GET".equals(request.getMethod()) || !"https".equals(uri.getScheme())
                    || !ASSET_HOST.equals(uri.getAuthority()) || path == null || !path.startsWith(ASSET_PREFIX)) {
                return blockedResource();
            }

            String assetName = path.substring(ASSET_PREFIX.length());
            if (!ASSET_NAME.matcher(assetName).matches()) {
                return blockedResource();
            }

            try {
                Map<String, String> headers = new HashMap<>();
                headers.put("Content-Security-Policy", CONTENT_POLICY);
                headers.put("X-Content-Type-Options", "nosniff");
                headers.put("Cache-Control", "no-store");
                String mime = assetMimeType(assetName);
                String encoding = mime.startsWith("text/") || mime.startsWith("application/") ? "UTF-8" : null;
                return new WebResourceResponse(mime, encoding, 200, "OK", headers, getAssets().open(assetName));
            } catch (IOException error) {
                return blockedResource();
            }
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            if (ENTRY_PAGE.equals(url)) {
                pageReady = false;
            }
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (ENTRY_PAGE.equals(url)) {
                pageReady = true;
                if (Build.VERSION.SDK_INT >= 30) {
                    sendKeyboardVisibility();
                }
                if (deferredResult != null) {
                    sendResult(deferredResult);
                    deferredResult = null;
                }
                if (deferredAttachment != null) {
                    sendBridgeResult("ledgerAttachmentResult", deferredAttachment);
                    deferredAttachment = null;
                }
            }
        }
    }

    private static WebResourceResponse blockedResource() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", Collections.emptyMap(),
                new ByteArrayInputStream(new byte[0]));
    }

    private static String assetMimeType(String filename) {
        String extension = filename.substring(filename.lastIndexOf('.') + 1);
        switch (extension) {
            case "html": return "text/html";
            case "css": return "text/css";
            case "js": return "text/javascript";
            case "json": return "application/json";
            case "svg": return "image/svg+xml";
            case "png": return "image/png";
            case "jpg":
            case "jpeg": return "image/jpeg";
            case "webp": return "image/webp";
            case "woff2": return "font/woff2";
            default: return "application/octet-stream";
        }
    }

    public final class LedgerBridge {
        @JavascriptInterface
        public boolean hasAIKey(String endpoint) {
            return ai.hasKey(endpoint);
        }

        @JavascriptInterface
        public boolean setAIKey(String endpoint, String key) {
            return ai.setKey(endpoint, key);
        }

        @JavascriptInterface
        public boolean clearAIKey() {
            return ai.clearKey();
        }

        @JavascriptInterface
        public boolean clearAIKeyForEndpoint(String endpoint) {
            return ai.clearKey(endpoint);
        }

        @JavascriptInterface
        public void requestAI(String id, String endpoint, String body) {
            ai.request(id, endpoint, body);
        }

        @JavascriptInterface
        public void cancelAI(String id) {
            ai.cancel(id);
        }

        @JavascriptInterface
        public void exportFile(String filename, String mimeType, String contents) {
            runOnUiThread(() -> beginExport(filename, mimeType, contents));
        }

        @JavascriptInterface
        public void importBackup() {
            runOnUiThread(() -> {
                if (pendingRequest != 0 || isFinishing()) {
                    return;
                }
                pendingRequest = IMPORT_DOCUMENT;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[] {"application/json", "text/plain", "application/octet-stream"});
                openPicker(intent, IMPORT_DOCUMENT);
            });
        }

        @JavascriptInterface
        public void pickAttachment(String id, String kind) {
            if (id == null || !id.matches("[a-zA-Z0-9_-]{1,70}")) return;
            runOnUiThread(() -> beginAttachment(id, kind, 1, false));
        }

        @JavascriptInterface
        public void pickAttachments(String id, String kind, int limit) {
            if (id == null || !id.matches("[a-zA-Z0-9_-]{1,70}")) return;
            runOnUiThread(() -> beginAttachment(id, kind, limit, true));
        }
    }

    @SuppressWarnings("deprecation")
    private void beginAttachment(String id, String kind, int limit, boolean batch) {
        if (pendingRequest != 0 || isFinishing()) {
            deliverAttachment(id, "error", null, null, "另一个文件选择操作正在进行。", batch);
            return;
        }
        boolean photo = "photo".equals(kind);
        if (!photo && !"file".equals(kind)) {
            deliverAttachment(id, "error", null, null, "未识别的附件来源。", batch);
            return;
        }
        if (limit < 1 || limit > MAX_ATTACHMENTS) {
            deliverAttachment(id, "error", null, null, "附件数量已达上限。", batch);
            return;
        }
        pendingRequest = photo ? PICK_PHOTO : PICK_ATTACHMENT;
        pendingAttachmentId = id;
        pendingAttachmentLimit = limit;
        pendingAttachmentBatch = batch;
        if (photo && Build.VERSION.SDK_INT >= 33) {
            try {
                Intent photos = new Intent(MediaStore.ACTION_PICK_IMAGES).setType("image/*");
                if (limit > 1) {
                    photos.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, Math.min(limit, MediaStore.getPickImagesMaxLimit()));
                }
                startActivityForResult(photos, PICK_PHOTO);
                pickerOpen = true;
                return;
            } catch (RuntimeException ignored) {
                // Some Android builds do not expose the system photo picker.
            }
        }
        Intent files = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(photo ? "image/*" : "*/*");
        files.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, limit > 1);
        if (!photo) {
            files.putExtra(Intent.EXTRA_MIME_TYPES, new String[] {"image/*", "text/*", "application/json", "application/pdf",
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/octet-stream"});
        }
        try {
            startActivityForResult(files, pendingRequest);
            pickerOpen = true;
        } catch (RuntimeException error) {
            finishAttachment(id, "error", null, null, "无法打开系统附件选择器。");
        }
    }

    private void handleAttachmentResult(int request, int resultCode, Intent data) {
        if (request != pendingRequest || pendingAttachmentId == null || !pickerOpen) return;
        pickerOpen = false;
        String id = pendingAttachmentId;
        if (resultCode != RESULT_OK) {
            finishAttachment(id, "cancel", null, null, null);
            return;
        }
        int limit = pendingAttachmentLimit;
        Set<Uri> selected = attachmentUris(data, limit);
        if (selected.isEmpty()) {
            finishAttachment(id, "error", null, null, "未收到可读取的附件。");
            return;
        }
        new Thread(() -> readAttachments(id, selected, limit, request == PICK_PHOTO), "LedgerAttachmentIO").start();
    }

    private static Set<Uri> attachmentUris(Intent data, int limit) {
        Set<Uri> selected = new LinkedHashSet<>();
        if (data == null) return selected;
        ClipData clip = data.getClipData();
        if (clip != null) {
            for (int index = 0; index < clip.getItemCount() && selected.size() <= limit; index++) {
                Uri uri = clip.getItemAt(index).getUri();
                if (uri != null && "content".equals(uri.getScheme())) selected.add(uri);
            }
        }
        Uri single = data.getData();
        if (single != null && "content".equals(single.getScheme())) selected.add(single);
        return selected;
    }

    private void readAttachments(String id, Set<Uri> selected, int limit, boolean photo) {
        JSONArray files = new JSONArray();
        JSONArray issues = new JSONArray();
        String fallback = photo ? "相册图片" : "账单文件";
        int textChars = 0;
        int imageCount = 0;
        int bytes = 0;
        int read = 0;
        for (Uri uri : selected) {
            if (read++ >= limit) {
                issues.put("本次最多可添加 " + limit + " 个附件，超出部分未添加。");
                break;
            }
            String name = AttachmentReader.cleanName(documentName(uri, fallback), fallback);
            try {
                JSONObject file = AttachmentReader.read(getApplicationContext(), uri, name, photo);
                int chars = file.optString("text").length();
                JSONArray images = file.optJSONArray("images");
                int count = images == null ? 0 : images.length();
                int size = file.toString().getBytes(StandardCharsets.UTF_8).length;
                if (textChars + chars > MAX_ATTACHMENT_TEXT) {
                    issues.put(name + "：附件文字总量过长，请拆分发送。");
                } else if (imageCount + count > MAX_ATTACHMENT_IMAGES) {
                    issues.put(name + "：图片和 PDF 页面合计最多 " + MAX_ATTACHMENT_IMAGES + " 张。");
                } else if (bytes + size > MAX_ATTACHMENT_BYTES) {
                    issues.put(name + "：附件总量过大，请分次发送。");
                } else {
                    files.put(file);
                    textChars += chars;
                    imageCount += count;
                    bytes += size;
                }
            } catch (AttachmentReader.AttachmentException error) {
                issues.put(name + "：" + error.getMessage());
            } catch (IOException | RuntimeException error) {
                issues.put(name + "：无法读取，请检查文件后重试。");
            }
        }
        String status = files.length() > 0 ? "success" : "error";
        String message = files.length() > 0 ? null : issues.optString(0, "附件读取失败。");
        runOnUiThread(() -> finishAttachment(id, status, files, issues, message));
    }

    private void finishAttachment(String id, String status, JSONArray files, JSONArray issues, String message) {
        boolean batch = pendingAttachmentBatch;
        pendingRequest = 0;
        pendingAttachmentId = null;
        pendingAttachmentLimit = 0;
        pendingAttachmentBatch = false;
        pickerOpen = false;
        deliverAttachment(id, status, files, issues, message, batch);
    }

    private void deliverAttachment(String id, String status, JSONArray files, JSONArray issues, String message, boolean batch) {
        if (isFinishing() || isDestroyed()) return;
        JSONObject result = new JSONObject();
        try {
            result.put("id", id).put("status", status).put("message", message);
            if (batch) {
                result.put("files", files).put("issues", issues);
            } else if (files != null) {
                result.put("file", files.optJSONObject(0));
            }
        } catch (JSONException error) {
            throw new IllegalStateException(error);
        }
        if (pageReady) sendBridgeResult("ledgerAttachmentResult", result);
        else deferredAttachment = result;
    }

    private void beginExport(String filename, String mimeType, String contents) {
        if (pendingRequest != 0 || isFinishing()) {
            return;
        }

        pendingRequest = EXPORT_DOCUMENT;
        if (filename == null || filename.isEmpty() || filename.length() > 160 || contents == null
                || contents.length() > MAX_DOCUMENT_BYTES || !("application/json".equals(mimeType) || "text/csv".equals(mimeType))) {
            completeRequest(EXPORT_DOCUMENT, "error", null, null);
            return;
        }

        pendingFilename = filename.replaceAll("[\\p{Cntrl}/\\\\]", "_");
        new Thread(() -> {
            try {
                byte[] bytes = contents.getBytes(StandardCharsets.UTF_8);
                if (bytes.length > MAX_DOCUMENT_BYTES) {
                    throw new IOException("The document exceeds the size limit");
                }
                try (OutputStream output = new FileOutputStream(stagedExport())) {
                    output.write(bytes);
                }
                runOnUiThread(() -> {
                    if (isFinishing() || isDestroyed()) {
                        stagedExport().delete();
                        return;
                    }
                    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType(mimeType);
                    intent.putExtra(Intent.EXTRA_TITLE, pendingFilename);
                    openPicker(intent, EXPORT_DOCUMENT);
                });
            } catch (IOException | SecurityException error) {
                runOnUiThread(() -> completeRequest(EXPORT_DOCUMENT, "error", null, null));
            }
        }, "LedgerExportPrepare").start();
    }

    @SuppressWarnings("deprecation")
    private void openPicker(Intent intent, int requestCode) {
        try {
            startActivityForResult(intent, requestCode);
            pickerOpen = true;
        } catch (RuntimeException error) {
            completeRequest(requestCode, "error", null, null);
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == PICK_PHOTO || requestCode == PICK_ATTACHMENT) {
            handleAttachmentResult(requestCode, resultCode, data);
            return;
        }
        if (requestCode != EXPORT_DOCUMENT && requestCode != IMPORT_DOCUMENT) {
            return;
        }
        pickerOpen = false;
        pendingRequest = requestCode;
        if (resultCode != RESULT_OK) {
            completeRequest(requestCode, "cancel", null, null);
            return;
        }

        Uri uri = data == null ? null : data.getData();
        if (uri == null || !"content".equals(uri.getScheme())) {
            completeRequest(requestCode, "error", null, null);
            return;
        }
        String suggestedFilename = pendingFilename;
        new Thread(() -> {
            try {
                String text = null;
                if (requestCode == EXPORT_DOCUMENT) {
                    writeDocument(uri);
                } else {
                    text = readDocument(uri);
                }
                String filename = documentName(uri, suggestedFilename);
                String resultText = text;
                runOnUiThread(() -> completeRequest(requestCode, "success", resultText, filename));
            } catch (IOException | SecurityException error) {
                runOnUiThread(() -> completeRequest(requestCode, "error", null, null));
            }
        }, "LedgerDocumentIO").start();
    }

    private void writeDocument(Uri uri) throws IOException {
        try (InputStream input = new FileInputStream(stagedExport());
                OutputStream output = getContentResolver().openOutputStream(uri, "wt")) {
            if (output == null) {
                throw new IOException("No writable document");
            }
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) != -1) {
                output.write(buffer, 0, count);
            }
        }
    }

    private String readDocument(Uri uri) throws IOException {
        try (InputStream input = getContentResolver().openInputStream(uri);
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            if (input == null) {
                throw new IOException("No readable document");
            }
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) != -1) {
                if (output.size() + count > MAX_DOCUMENT_BYTES) {
                    throw new IOException("The document exceeds the size limit");
                }
                output.write(buffer, 0, count);
            }
            String text = StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(output.toByteArray())).toString();
            return text.startsWith("\uFEFF") ? text.substring(1) : text;
        }
    }

    private String documentName(Uri uri, String fallback) {
        try (Cursor cursor = getContentResolver().query(uri,
                new String[] {OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            return cursor != null && cursor.moveToFirst() ? cursor.getString(0) : fallback;
        } catch (RuntimeException error) {
            return fallback;
        }
    }

    private File stagedExport() {
        return new File(getCacheDir(), "pending-export");
    }

    private void completeRequest(int requestCode, String status, String text, String filename) {
        if (requestCode == EXPORT_DOCUMENT) {
            stagedExport().delete();
        }
        pendingRequest = 0;
        pendingFilename = null;
        pickerOpen = false;
        if (isFinishing() || isDestroyed()) {
            return;
        }

        JSONObject result = new JSONObject();
        try {
            result.put("action", requestCode == EXPORT_DOCUMENT ? "export" : "import");
            result.put("status", status);
            result.put("text", text);
            result.put("filename", filename);
        } catch (JSONException error) {
            throw new IllegalStateException(error);
        }

        if (pageReady) {
            sendResult(result);
        } else {
            deferredResult = result;
        }
    }

    private void sendResult(JSONObject result) {
        sendBridgeResult("ledgerAndroidResult", result);
    }

    private void sendKeyboardVisibility() {
        if (!pageReady || web == null || isDestroyed()) {
            return;
        }
        web.evaluateJavascript("if (typeof window.ledgerKeyboardChanged === 'function') "
                + "window.ledgerKeyboardChanged(" + keyboardVisible + ")", null);
    }

    private void sendBridgeResult(String callback, JSONObject result) {
        if (web == null || isDestroyed()) {
            return;
        }
        String argument = JSONObject.quote(result.toString()).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
        web.evaluateJavascript("if (typeof window." + callback + " === 'function') "
                + "window." + callback + "(JSON.parse(" + argument + "))", null);
    }
}
