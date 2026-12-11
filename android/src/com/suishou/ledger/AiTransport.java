package com.suishou.ledger;

import android.content.Context;
import android.util.JsonReader;
import android.util.JsonToken;

import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.StringReader;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.regex.Pattern;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLException;

final class AiTransport implements AutoCloseable {
    private static final Pattern REQUEST_ID = Pattern.compile("[a-zA-Z0-9_-]{1,96}");
    private static final int MAX_ENDPOINT_LENGTH = 2048;
    private static final int MAX_REQUEST_BYTES = 1024 * 1024;
    private static final int MAX_RESPONSE_BYTES = 1024 * 1024;
    private static final int CONNECT_TIMEOUT_MS = 10_000;
    private static final int READ_TIMEOUT_MS = 50_000;
    private static final int TOTAL_TIMEOUT_SECONDS = 75;
    private static final int REASONING_READ_TIMEOUT_MS = 165_000;
    private static final int REASONING_TOTAL_TIMEOUT_SECONDS = 175;
    private static final Pattern GEMINI_REASONING_MODEL = Pattern.compile("^gemini-[34](?:[.-].*|$)", Pattern.CASE_INSENSITIVE);
    private static final String OUT_OF_TIME = "接口响应超时，请稍后重试。";
    private static final String REASONING_OUT_OF_TIME = "思考超时，请降低思考程度或重试。";

    private final AiCredentialStore credentials;
    private final Consumer<JSONObject> listener;
    private final ThreadPoolExecutor workers = new ThreadPoolExecutor(0, 2, 15, TimeUnit.SECONDS,
            new SynchronousQueue<>(), task -> new Thread(task, "LedgerAiRequest"));
    private final ScheduledThreadPoolExecutor timers = new ScheduledThreadPoolExecutor(2,
            task -> new Thread(task, "LedgerAiControl"));

    private Request active;
    private boolean closed;

    AiTransport(Context context, Consumer<JSONObject> listener) {
        this.credentials = new AiCredentialStore(context);
        this.listener = listener;
        timers.setRemoveOnCancelPolicy(true);
        timers.setExecuteExistingDelayedTasksAfterShutdownPolicy(false);
    }

    boolean hasKey(String endpoint) {
        URI url = parseEndpoint(endpoint);
        return url != null && credentials.hasKey(url.toASCIIString());
    }

    synchronized boolean setKey(String endpoint, String key) {
        URI url = parseEndpoint(endpoint);
        if (url == null || !credentials.saveKey(url.toASCIIString(), key)) {
            return false;
        }
        cancelEndpoint(url.toASCIIString());
        return true;
    }

    synchronized boolean clearKey() {
        cancelCurrent();
        return credentials.clearLegacyKey();
    }

    synchronized boolean clearKey(String endpoint) {
        URI url = parseEndpoint(endpoint);
        if (url == null || !credentials.clearKey(url.toASCIIString())) {
            return false;
        }
        cancelEndpoint(url.toASCIIString());
        return true;
    }

    void request(String id, String endpoint, String body) {
        if (id == null || !REQUEST_ID.matcher(id).matches()) {
            listener.accept(result(id != null && id.length() <= 96 ? id : "", "error", 0, null, "请求编号无效。"));
            return;
        }
        URI url = parseEndpoint(endpoint);
        if (url == null) {
            listener.accept(result(id, "error", 0, null, "请输入有效的 HTTPS 接口地址。"));
            return;
        }
        if (body == null || body.length() > MAX_REQUEST_BYTES) {
            listener.accept(result(id, "error", 0, null, "请求内容为空或太长。"));
            return;
        }
        byte[] payload = body.getBytes(StandardCharsets.UTF_8);
        JSONObject request = jsonObject(body);
        if (payload.length > MAX_REQUEST_BYTES || request == null || request.optBoolean("stream", false)) {
            listener.accept(result(id, "error", 0, null, "请求超出长度限制，或使用了不支持的格式。"));
            return;
        }

        synchronized (this) {
            if (closed) {
                return;
            }
            if (active != null) {
                if (!active.id.equals(id)) {
                    listener.accept(result(id, "error", 0, null, "有一条请求正在处理，请稍后重试。"));
                }
                return;
            }
            String address = url.toASCIIString();
            String key = credentials.readKey(address);
            if (key == null) {
                listener.accept(result(id, "error", 0, null, "请为当前接口保存 API 密钥。"));
                return;
            }
            boolean reasoning = usesReasoning(url, request);
            int totalTimeout = reasoning ? REASONING_TOTAL_TIMEOUT_SECONDS : TOTAL_TIMEOUT_SECONDS;
            Request next = new Request(id, address, reasoning);
            active = next;
            try {
                next.timeout = timers.schedule(() -> finish(next, result(id, "error", 0, null, timeoutMessage(next)), true),
                        totalTimeout, TimeUnit.SECONDS);
                next.work = workers.submit(() -> send(next, url, payload, key));
            } catch (RejectedExecutionException error) {
                finish(next, result(id, "error", 0, null, "上一次请求正在结束，请稍后重试。"), true);
            }
        }
    }

    synchronized void cancel(String id) {
        if (active != null && active.id.equals(id)) {
            cancelCurrent();
        }
    }

    private synchronized void cancelEndpoint(String endpoint) {
        if (active != null && active.endpoint.equals(endpoint)) {
            cancelCurrent();
        }
    }

    private synchronized void cancelCurrent() {
        if (active != null) {
            finish(active, result(active.id, "cancel", 0, null, null), true);
        }
    }

    private void send(Request request, URI endpoint, byte[] payload, String key) {
        HttpsURLConnection connection = null;
        JSONObject output;
        try {
            if (request.cancelled) {
                return;
            }
            connection = (HttpsURLConnection) endpoint.toURL().openConnection();
            request.connection = connection;
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
            connection.setReadTimeout(request.reasoning ? REASONING_READ_TIMEOUT_MS : READ_TIMEOUT_MS);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Authorization", "Bearer " + key);
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            connection.setDoOutput(true);
            connection.setFixedLengthStreamingMode(payload.length);
            if (request.cancelled) {
                return;
            }
            try (OutputStream requestBody = connection.getOutputStream()) {
                requestBody.write(payload);
            }
            int code = connection.getResponseCode();
            if (code >= 200 && code < 300) {
                String body = readResponse(connection);
                output = result(request.id, "success", code, body, null);
            } else {
                output = result(request.id, "error", code, null, httpMessage(code));
            }
        } catch (ResponseException error) {
            output = result(request.id, "error", 0, null, error.getMessage());
        } catch (SocketTimeoutException error) {
            output = result(request.id, "error", 0, null, timeoutMessage(request));
        } catch (SSLException error) {
            output = result(request.id, "error", 0, null, "无法验证接口的安全连接，请检查 HTTPS 设置。");
        } catch (IOException | RuntimeException error) {
            output = result(request.id, "error", 0, null, "无法连接接口，请检查地址和网络后重试。");
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
        finish(request, output, false);
    }

    private static String readResponse(HttpsURLConnection connection) throws IOException {
        if (connection.getContentLengthLong() > MAX_RESPONSE_BYTES) {
            throw new ResponseException("接口回复太长，请缩短问题后重试。");
        }
        try (InputStream input = connection.getInputStream(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) != -1) {
                if (output.size() + count > MAX_RESPONSE_BYTES) {
                    throw new ResponseException("接口回复太长，请缩短问题后重试。");
                }
                output.write(buffer, 0, count);
            }
            String text = StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(output.toByteArray())).toString();
            if (!isJsonResponse(text)) {
                throw new ResponseException("接口返回了无法读取的回复，请检查服务设置。");
            }
            return text;
        } catch (CharacterCodingException error) {
            throw new ResponseException("接口返回了无法读取的回复，请检查服务设置。");
        }
    }

    private static boolean isJsonResponse(String text) {
        try (JsonReader reader = new JsonReader(new StringReader(text))) {
            if (reader.peek() != JsonToken.BEGIN_OBJECT) {
                return false;
            }
            reader.skipValue();
            return reader.peek() == JsonToken.END_DOCUMENT;
        } catch (IOException | IllegalStateException error) {
            return false;
        }
    }

    private synchronized void finish(Request request, JSONObject result, boolean abort) {
        if (active != request) {
            return;
        }
        active = null;
        if (request.timeout != null) {
            request.timeout.cancel(false);
        }
        if (abort) {
            request.cancelled = true;
            if (request.work != null) {
                request.work.cancel(true);
            }
            HttpsURLConnection connection = request.connection;
            if (connection != null) {
                timers.execute(connection::disconnect);
            }
        }
        if (!closed) {
            listener.accept(result);
        }
    }

    @Override
    public synchronized void close() {
        if (closed) {
            return;
        }
        closed = true;
        cancelCurrent();
        workers.shutdownNow();
        timers.shutdown();
    }

    private static URI parseEndpoint(String value) {
        if (value == null || value.length() > MAX_ENDPOINT_LENGTH) {
            return null;
        }
        try {
            URI address = URI.create(value.trim());
            String host = address.getHost();
            String path = address.getRawPath();
            int port = address.getPort();
            if (!"https".equalsIgnoreCase(address.getScheme()) || host == null || path == null || path.isEmpty()
                    || address.getRawUserInfo() != null || address.getRawQuery() != null || address.getRawFragment() != null
                    || port == 0 || port > 65535) {
                return null;
            }
            String authority = port == -1 ? host : host + ":" + port;
            return authority.equalsIgnoreCase(address.getRawAuthority()) && address.toASCIIString().length() <= MAX_ENDPOINT_LENGTH
                    ? address : null;
        } catch (IllegalArgumentException error) {
            return null;
        }
    }

    private static JSONObject jsonObject(String text) {
        if (!text.trim().startsWith("{")) {
            return null;
        }
        try {
            JSONTokener tokener = new JSONTokener(text);
            Object value = tokener.nextValue();
            return value instanceof JSONObject && tokener.nextClean() == 0 ? (JSONObject) value : null;
        } catch (JSONException error) {
            return null;
        }
    }

    private static boolean usesReasoning(URI endpoint, JSONObject body) {
        switch (body.optString("reasoning_effort", "")) {
            case "low":
            case "medium":
            case "high":
            case "max":
                return true;
            case "":
                return "generativelanguage.googleapis.com".equalsIgnoreCase(endpoint.getHost())
                        && GEMINI_REASONING_MODEL.matcher(body.optString("model", "")).matches();
            default:
                return false;
        }
    }

    private static String timeoutMessage(Request request) {
        return request.reasoning ? REASONING_OUT_OF_TIME : OUT_OF_TIME;
    }

    private static String httpMessage(int code) {
        if (code >= 300 && code < 400) {
            return "接口返回了重定向，请填写最终的 HTTPS 地址。";
        }
        switch (code) {
            case 400:
            case 404:
            case 422: return "服务未接受请求，请检查接口地址和模型名称。";
            case 401:
            case 403: return "密钥无效，或服务拒绝访问。";
            case 408:
            case 504: return OUT_OF_TIME;
            case 429: return "服务请求太频繁或额度已用完，请稍后重试。";
            default: return "AI 服务暂时无法回复，请稍后重试。";
        }
    }

    private static JSONObject result(String id, String status, int code, String body, String message) {
        JSONObject result = new JSONObject();
        try {
            result.put("id", id);
            result.put("status", status);
            if (code > 0) {
                result.put("code", code);
            }
            result.put("body", body);
            result.put("message", message);
            return result;
        } catch (JSONException error) {
            throw new IllegalStateException(error);
        }
    }

    private static final class Request {
        final String id;
        final String endpoint;
        final boolean reasoning;
        volatile HttpsURLConnection connection;
        volatile boolean cancelled;
        Future<?> work;
        ScheduledFuture<?> timeout;

        Request(String id, String endpoint, boolean reasoning) {
            this.id = id;
            this.endpoint = endpoint;
            this.reasoning = reasoning;
        }
    }

    private static final class ResponseException extends IOException {
        ResponseException(String message) {
            super(message);
        }
    }
}
