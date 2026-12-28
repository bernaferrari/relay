package dev.relay.qa.receiver;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.graphics.Insets;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;

import com.google.android.gms.auth.api.phone.SmsRetriever;
import com.google.android.gms.common.api.CommonStatusCodes;
import com.google.android.gms.common.api.Status;

import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/** Listener and credentials live only for the visible operator session. */
public final class ReceiverActivity extends Activity {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable watchdog = this::arm;
    private final Runnable startupTimeout = this::retrieverFailed;
    private final Runnable heartbeat = this::announceReady;
    private TextView status, connection, detail;
    private EditText origin, alias, token;
    private Button toggle;
    private String appHash, activeAlias;
    private ReceiptClient client;
    private ThreadPoolExecutor sender;
    private int generation, delivered;
    private boolean resumed, armed;
    private long nextReadyAt;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        setContentView(R.layout.receiver);
        if (Build.VERSION.SDK_INT >= 35) {
            findViewById(R.id.surface).setOnApplyWindowInsetsListener((view, window) -> {
                Insets safe = window.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return window;
            });
        }
        status = findViewById(R.id.status);
        connection = findViewById(R.id.connection);
        detail = findViewById(R.id.detail);
        origin = findViewById(R.id.origin);
        alias = findViewById(R.id.alias);
        token = findViewById(R.id.token);
        toggle = findViewById(R.id.toggle);
        appHash = installedHash();
        if (appHash == null) {
            toggle.setEnabled(false);
            showDetail(getString(R.string.signing_error), true);
            return;
        }
        ((TextView) findViewById(R.id.hash)).setText(appHash);
        toggle.setOnClickListener(view -> {
            if (client == null) startListening();
            else stopListening();
        });
    }

    @SuppressWarnings("deprecation")
    private String installedHash() {
        try {
            SigningInfo info = getPackageManager().getPackageInfo(getPackageName(),
                    PackageManager.GET_SIGNING_CERTIFICATES).signingInfo;
            if (info == null) return null;
            Signature[] signers = info.getApkContentsSigners();
            if (signers == null || signers.length != 1) return null;
            return LabReceipt.appHash(getPackageName(), signers[0].toCharsString());
        } catch (PackageManager.NameNotFoundException invalidPackage) {
            return null;
        }
    }

    private void startListening() {
        String broker = origin.getText().toString().trim();
        String name = alias.getText().toString();
        try {
            ReceiptClient.brokerOrigin(broker);
        } catch (IllegalArgumentException invalid) {
            origin.setError(getString(R.string.origin_error));
            origin.requestFocus();
            return;
        }
        if (!LabReceipt.validAlias(name)) {
            alias.setError(getString(R.string.alias_error));
            alias.requestFocus();
            return;
        }
        try {
            client = new ReceiptClient(broker, token.getText().toString());
        } catch (IllegalArgumentException invalid) {
            token.setError(getString(R.string.token_error));
            token.requestFocus();
            return;
        }
        token.getText().clear();
        getSystemService(InputMethodManager.class).hideSoftInputFromWindow(toggle.getWindowToken(), 0);
        activeAlias = name;
        delivered = 0;
        nextReadyAt = 0;
        sender = new ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, new ArrayBlockingQueue<>(8));
        findViewById(R.id.fields).setVisibility(View.GONE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        toggle.setText(R.string.stop);
        connection.setVisibility(View.VISIBLE);
        showConnection(R.string.connecting, false);
        showDetail(getString(R.string.waiting), false);
        IntentFilter filter = new IntentFilter(SmsRetriever.SMS_RETRIEVED_ACTION);
        // Play services is external. Its signature permission authenticates the sender.
        registerReceiver(receiver, filter, SmsRetriever.SEND_PERMISSION, null,
                Build.VERSION.SDK_INT >= 33 ? RECEIVER_EXPORTED : 0);
        arm();
    }

    private void arm() {
        if (client == null) return;
        armed = false;
        pauseReady();
        int ticket = ++generation;
        main.removeCallbacks(watchdog);
        main.removeCallbacks(startupTimeout);
        main.postDelayed(startupTimeout, TimeUnit.SECONDS.toMillis(20));
        status.setText(R.string.arming);
        SmsRetriever.getClient(this).startSmsRetriever().addOnCompleteListener(task -> {
            if (client == null || ticket != generation) return;
            main.removeCallbacks(startupTimeout);
            if (!task.isSuccessful()) {
                retrieverFailed();
                return;
            }
            status.setText(getString(R.string.ready, activeAlias));
            armed = true;
            scheduleReady();
            // Play services normally sends TIMEOUT after five minutes.
            main.postDelayed(watchdog, TimeUnit.SECONDS.toMillis(310));
        });
    }

    private void scheduleReady() {
        main.removeCallbacks(heartbeat);
        if (armed && resumed) main.postAtTime(heartbeat, nextReadyAt);
    }

    private void announceReady() {
        if (!armed || !resumed || client == null) return;
        int ticket = generation;
        nextReadyAt = SystemClock.uptimeMillis() + TimeUnit.SECONDS.toMillis(10);
        client.announceReady(activeAlias, result -> main.post(() -> {
            if (ticket != generation || !armed || !resumed) return;
            switch (result) {
                case DELIVERED -> showConnection(R.string.connected, false);
                case REFUSED -> showConnection(R.string.connection_refused, true);
                case OFFLINE -> showConnection(R.string.connection_offline, true);
                case STOPPED -> { }
            }
        }));
        scheduleReady();
    }

    private void showConnection(int message, boolean error) {
        connection.setText(message);
        connection.setTextColor(getColor(error ? R.color.problem : R.color.accent));
    }

    private void pauseReady() {
        main.removeCallbacks(heartbeat);
        if (client != null) client.cancelReady();
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        scheduleReady();
    }

    @Override protected void onPause() {
        resumed = false;
        pauseReady();
        super.onPause();
    }

    private void retrieverFailed() {
        stopListening();
        showDetail(getString(R.string.starting_failed), true);
    }

    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override @SuppressWarnings("deprecation")
        public void onReceive(Context context, Intent intent) {
            if (client == null || !SmsRetriever.SMS_RETRIEVED_ACTION.equals(intent.getAction())) return;
            Status result = intent.getParcelableExtra(SmsRetriever.EXTRA_STATUS);
            if (result == null) return;
            switch (result.getStatusCode()) {
                case CommonStatusCodes.TIMEOUT -> arm();
                case CommonStatusCodes.SUCCESS -> {
                    LabReceipt receipt = LabReceipt.parse(
                            intent.getStringExtra(SmsRetriever.EXTRA_SMS_MESSAGE), activeAlias, appHash);
                    // Every app-addressed message consumes a listen, including rejected envelopes.
                    arm();
                    if (receipt != null) acknowledge(receipt);
                }
                default -> retrieverFailed();
            }
        }
    };

    private void acknowledge(LabReceipt receipt) {
        ReceiptClient session = client;
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        showDetail(getString(R.string.acknowledging), false);
        try {
            sender.execute(() -> {
                ReceiptClient.Outcome result = session.send(receipt, deadline);
                main.post(() -> {
                    if (client != session) return;
                    switch (result) {
                        case DELIVERED -> showDetail(getString(R.string.confirmed, ++delivered), false);
                        case REFUSED -> showDetail(getString(R.string.refused), true);
                        case OFFLINE -> showDetail(getString(R.string.offline), true);
                        case STOPPED -> { }
                    }
                });
            });
        } catch (RejectedExecutionException full) {
            showDetail(getString(R.string.overloaded), true);
        }
    }

    private void showDetail(String message, boolean error) {
        detail.setText(message);
        detail.setTextColor(getColor(error ? R.color.problem : R.color.accent));
        detail.setVisibility(View.VISIBLE);
    }

    private void stopListening() {
        token.getText().clear();
        if (client == null) return;
        armed = false;
        pauseReady();
        main.removeCallbacks(watchdog);
        main.removeCallbacks(startupTimeout);
        ++generation;
        unregisterReceiver(receiver);
        client.close();
        sender.shutdownNow();
        client = null;
        sender = null;
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        findViewById(R.id.fields).setVisibility(View.VISIBLE);
        status.setText(R.string.idle);
        connection.setVisibility(View.GONE);
        detail.setVisibility(View.GONE);
        toggle.setText(R.string.start);
    }

    @Override protected void onStop() {
        stopListening();
        super.onStop();
    }
}
