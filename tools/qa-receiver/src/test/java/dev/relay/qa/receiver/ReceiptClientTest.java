package dev.relay.qa.receiver;

import mockwebserver3.MockResponse;
import mockwebserver3.MockWebServer;
import mockwebserver3.RecordedRequest;
import mockwebserver3.SocketEffect;
import org.junit.After;
import org.junit.Test;

import java.io.IOException;
import java.net.InetAddress;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

import static dev.relay.qa.receiver.ReceiptClient.Outcome.*;
import static org.junit.Assert.*;

public class ReceiptClientTest {
    private static final String TOKEN = "synthetic-lab-token-only".repeat(2);
    private static final String NONCE = "cbacbacbacbacbacbacbacbacbacbacb";
    private static final String HASH = "hnNLc+a9bvN";
    private static final LabReceipt RECEIPT = LabReceipt.parse(
            "Relay QA v1 phone " + NONCE + " 123456 8d04876a\n" + HASH, "phone", HASH);
    private MockWebServer server;

    private ReceiptClient client(int... statuses) throws IOException {
        server = new MockWebServer();
        for (int status : statuses) {
            MockResponse.Builder response = new MockResponse.Builder();
            if (status == 0) response.onResponseStart(new SocketEffect.CloseSocket());
            else response.code(status);
            if (status == 307) response.addHeader("Location", "/redirect");
            if (status == 503) response.addHeader("Retry-After", "0");
            server.enqueue(response.build());
        }
        server.start(InetAddress.getByName("127.0.0.1"), 0);
        return new ReceiptClient("http://127.0.0.1:" + server.getPort(), TOKEN);
    }

    @After public void tearDown() {
        if (server != null) server.close();
    }

    private static long deadline() {
        return System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
    }

    @Test public void acceptsOnlyHttpsOriginsOrExplicitIpv4Loopback() {
        assertEquals("https://lab.example.org:4230/",
                ReceiptClient.brokerOrigin("https://lab.example.org:4230/").toString());
        assertEquals("http://127.0.0.1:4230/",
                ReceiptClient.brokerOrigin("http://127.0.0.1:4230").toString());
        for (String invalid : new String[] {
                "", "http://localhost", "http://127.0.0.1.evil", "http://lab", "http://127.1",
                "https://a:b@lab", "https://lab/#key", "https://lab?", "https://lab:",
                "https://lab:0", "https://lab:65536", "https://lab/v1", "https://lab/%2f",
                "https://", "https:lab", "https:///lab", "file:///tmp", "https://lab\r\n"
        }) assertThrows(IllegalArgumentException.class, () -> ReceiptClient.brokerOrigin(invalid));
    }

    @Test public void refusesInvalidTokens() {
        for (String invalid : new String[] {
                "", "a".repeat(31), "a".repeat(257), TOKEN + " ", TOKEN + "\n", TOKEN + ":"
        }) assertThrows(IllegalArgumentException.class, () -> new ReceiptClient("https://lab", invalid));
    }

    @Test public void postsOnlyTheTwoExpectedFields() throws Exception {
        try (ReceiptClient client = client(200)) {
            assertEquals(DELIVERED, client.send(RECEIPT, deadline()));
            assertEquals(1, server.getRequestCount());
            RecordedRequest request = server.takeRequest();
            assertEquals("POST", request.getMethod());
            assertEquals("/v1/receipt", request.getTarget());
            assertEquals("Bearer " + TOKEN, request.getHeaders().get("Authorization"));
            assertEquals("{\"alias\":\"phone\",\"nonce\":\"" + NONCE + "\"}", request.getBody().utf8());
        }
    }

    private static CompletableFuture<ReceiptClient.Outcome> announce(ReceiptClient client) {
        CompletableFuture<ReceiptClient.Outcome> outcome = new CompletableFuture<>();
        client.announceReady("phone", outcome::complete);
        return outcome;
    }

    @Test public void sendsOnlyTheAliasForReadinessAndRequiresBrokerConfirmation() throws Exception {
        try (ReceiptClient client = client(401, 503, 200)) {
            server.enqueue(new MockResponse.Builder().body("{\"ok\":true}").build());
            assertEquals(REFUSED, announce(client).get(4, TimeUnit.SECONDS));
            assertEquals(OFFLINE, announce(client).get(4, TimeUnit.SECONDS));
            assertEquals(REFUSED, announce(client).get(4, TimeUnit.SECONDS));
            assertEquals(DELIVERED, announce(client).get(4, TimeUnit.SECONDS));
            assertEquals(4, server.getRequestCount());
            RecordedRequest request = server.takeRequest();
            assertEquals("POST", request.getMethod());
            assertEquals("/v1/ready", request.getTarget());
            assertEquals("Bearer " + TOKEN, request.getHeaders().get("Authorization"));
            assertEquals("{\"alias\":\"phone\"}", request.getBody().utf8());
        }
    }

    @Test public void receiptsProceedDuringAStalledReadinessCheck() throws Exception {
        try (ReceiptClient client = client()) {
            server.enqueue(new MockResponse.Builder()
                    .onResponseStart(SocketEffect.Stall.INSTANCE).build());
            server.enqueue(new MockResponse.Builder().code(200).build());
            CompletableFuture<ReceiptClient.Outcome> pending = announce(client);
            assertEquals("/v1/ready", server.takeRequest(2, TimeUnit.SECONDS).getTarget());
            assertEquals(DELIVERED, client.send(RECEIPT, deadline()));
            assertFalse(pending.isDone());
            client.cancelReady();
            assertEquals(STOPPED, pending.get(4, TimeUnit.SECONDS));
            assertEquals("/v1/receipt", server.takeRequest().getTarget());
        }
    }

    @Test public void stoppedOrInvalidReadinessDoesNotReachTheNetwork() throws Exception {
        ReceiptClient client = client(200);
        assertThrows(IllegalArgumentException.class, () -> client.announceReady("a\"b", value -> {}));
        client.close();
        assertEquals(STOPPED, announce(client).get(4, TimeUnit.SECONDS));
        assertEquals(0, server.getRequestCount());
    }

    @Test public void handlesConnectionLossAndRateLimits() throws Exception {
        try (ReceiptClient client = client(0, 429, 204)) {
            assertEquals(DELIVERED, client.send(RECEIPT, deadline()));
            assertEquals(3, server.getRequestCount());
        }
    }

    @Test public void capsWireAttemptsEvenWhenServerAsksForImmediateRetry() throws Exception {
        try (ReceiptClient client = client(503, 503, 503, 200)) {
            assertEquals(OFFLINE, client.send(RECEIPT, deadline()));
            assertEquals(3, server.getRequestCount());
        }
    }

    @Test public void neverFollowsRedirectsOrRetriesPermanentFailures() throws Exception {
        try (ReceiptClient client = client(307, 400, 401, 403, 409)) {
            for (int i = 1; i <= 5; i++) {
                assertEquals(REFUSED, client.send(RECEIPT, deadline()));
                assertEquals(i, server.getRequestCount());
            }
        }
    }

    @Test public void expiredOrStoppedWorkIsDiscardedLocally() throws Exception {
        ReceiptClient client = client(200);
        assertEquals(OFFLINE, client.send(RECEIPT, System.nanoTime() - 1));
        client.close();
        assertEquals(STOPPED, client.send(RECEIPT, deadline()));
        assertEquals(0, server.getRequestCount());
    }
}
