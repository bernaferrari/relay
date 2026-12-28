package dev.relay.qa.receiver;

import java.io.IOException;
import java.net.Proxy;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okio.BufferedSink;

/** One foreground listening session. Only sends readiness and delivery acknowledgements. */
final class ReceiptClient implements AutoCloseable {
    enum Outcome { DELIVERED, REFUSED, OFFLINE, STOPPED }
    private static final MediaType JSON = MediaType.get("application/json");
    private static final OkHttpClient HTTP = new OkHttpClient.Builder()
            .proxy(Proxy.NO_PROXY)
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .callTimeout(2800, TimeUnit.MILLISECONDS)
            .build();
    private final HttpUrl broker;
    private final String token;
    private volatile boolean closed;
    private volatile Call active;
    private Call readiness;

    ReceiptClient(String origin, String token) {
        this.broker = brokerOrigin(origin);
        if (!token.matches("[A-Za-z0-9._~+/=-]{32,256}")) {
            throw new IllegalArgumentException("Invalid receiver token");
        }
        this.token = token;
    }

    static HttpUrl brokerOrigin(String origin) {
        try {
            URI uri = new URI(origin);
            String host = uri.getHost();
            boolean https = "https".equals(uri.getScheme());
            boolean loopback = "http".equals(uri.getScheme()) && "127.0.0.1".equals(host);
            int port = uri.getPort();
            if ((!https && !loopback) || host == null || uri.getRawUserInfo() != null
                    || uri.getRawQuery() != null || uri.getRawFragment() != null
                    || !(uri.getRawPath().isEmpty() || uri.getRawPath().equals("/"))
                    || port == 0 || port > 65535 || uri.getRawAuthority().endsWith(":")) {
                throw new IllegalArgumentException("Expected a broker origin");
            }
            return HttpUrl.get(uri.toASCIIString());
        } catch (URISyntaxException invalid) {
            throw new IllegalArgumentException("Invalid broker origin");
        }
    }

    private Request request(String path, String json) {
        byte[] body = json.getBytes(StandardCharsets.UTF_8);
        return new Request.Builder()
                .url(broker.newBuilder().encodedPath(path).build())
                .header("Authorization", "Bearer " + token)
                .header("Cache-Control", "no-store")
                .post(new RequestBody() {
                    @Override public MediaType contentType() { return JSON; }
                    @Override public long contentLength() { return body.length; }
                    // Prevent implicit follow-ups such as a 503 with Retry-After: 0.
                    @Override public boolean isOneShot() { return true; }
                    @Override public void writeTo(BufferedSink sink) throws IOException {
                        sink.write(body);
                    }
                })
                .build();
    }

    /** Uses OkHttp's asynchronous dispatcher so a slow probe never holds the receipt queue. */
    synchronized void announceReady(String alias, Consumer<Outcome> callback) {
        if (!LabReceipt.validAlias(alias)) throw new IllegalArgumentException("Invalid alias");
        if (closed) {
            callback.accept(Outcome.STOPPED);
            return;
        }
        cancelReady();
        readiness = HTTP.newCall(request("/v1/ready", "{\"alias\":\"" + alias + "\"}"));
        readiness.enqueue(new Callback() {
            @Override public void onFailure(Call call, IOException failure) {
                callback.accept(finishReady(call, Outcome.OFFLINE));
            }

            @Override public void onResponse(Call call, Response response) {
                Outcome result;
                try (response) {
                    int status = response.code();
                    if (status == 200 && response.peekBody(128).string().trim()
                            .matches("\\{\\s*\"ok\"\\s*:\\s*true\\s*\\}")) {
                        result = Outcome.DELIVERED;
                    } else if (status == 429 || status >= 500) {
                        result = Outcome.OFFLINE;
                    } else {
                        result = Outcome.REFUSED;
                    }
                } catch (IOException failed) {
                    result = Outcome.OFFLINE;
                }
                callback.accept(finishReady(call, result));
            }
        });
    }

    private synchronized Outcome finishReady(Call call, Outcome outcome) {
        if (closed || readiness != call) return Outcome.STOPPED;
        readiness = null;
        return outcome;
    }

    synchronized void cancelReady() {
        Call call = readiness;
        readiness = null;
        if (call != null) call.cancel();
    }

    /** The deadline includes time spent waiting for a previous acknowledgement. */
    Outcome send(LabReceipt receipt, long deadlineNanos) {
        Request request = request("/v1/receipt", receipt.body());
        for (int attempt = 0; attempt < 3; attempt++) {
            if (closed) return Outcome.STOPPED;
            if (attempt > 0) {
                long pause = 350L * attempt;
                if (deadlineNanos - System.nanoTime() <= TimeUnit.MILLISECONDS.toNanos(pause)) {
                    return Outcome.OFFLINE;
                }
                try {
                    Thread.sleep(pause);
                } catch (InterruptedException stopped) {
                    Thread.currentThread().interrupt();
                    return Outcome.STOPPED;
                }
            }
            long remaining = deadlineNanos - System.nanoTime();
            if (remaining <= 0) return Outcome.OFFLINE;
            Call call = HTTP.newCall(request);
            call.timeout().timeout(Math.min(remaining, TimeUnit.MILLISECONDS.toNanos(2800)),
                    TimeUnit.NANOSECONDS);
            active = call;
            try {
                if (closed) return Outcome.STOPPED;
                try (Response response = call.execute()) {
                    if (response.isSuccessful()) return Outcome.DELIVERED;
                    int status = response.code();
                    if (status != 429 && (status < 500 || status >= 600)) return Outcome.REFUSED;
                }
            } catch (IOException failure) {
                // The operator sees a generic failure. Never log message or request diagnostics.
            } finally {
                active = null;
            }
        }
        return closed ? Outcome.STOPPED : Outcome.OFFLINE;
    }

    @Override public void close() {
        closed = true;
        cancelReady();
        Call call = active;
        if (call != null) call.cancel();
    }
}
