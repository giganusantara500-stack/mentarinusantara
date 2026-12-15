package id.giganusantara.mentari.loket;

import android.Manifest;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.KeyEvent;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.core.content.FileProvider;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final UUID SPP = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private long lastBackMs;
    private final Map<String, BluetoothDevice> foundPrinters = new LinkedHashMap<>();
    private BroadcastReceiver scanReceiver;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        scanReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (!BluetoothDevice.ACTION_FOUND.equals(intent.getAction())) return;
                BluetoothDevice device = intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
                if (device == null) return;
                foundPrinters.put(device.getAddress(), device);
            }
        };
        IntentFilter filter = new IntentFilter(BluetoothDevice.ACTION_FOUND);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(scanReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(scanReceiver, filter);
        attachPdfBridge();
        WebView webView = getBridge().getWebView();
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                onPhoneBack(webView);
            }
        });
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.getKeyCode() == KeyEvent.KEYCODE_BACK && event.getAction() == KeyEvent.ACTION_UP) {
            WebView webView = getBridge() == null ? null : getBridge().getWebView();
            if (webView != null) onPhoneBack(webView);
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    private void onPhoneBack(WebView webView) {
        long now = android.os.SystemClock.uptimeMillis();
        if (now - lastBackMs < 400) return;
        lastBackMs = now;
        webView.evaluateJavascript("window.mentariBack?window.mentariBack():'exit'", value -> {
            if (value != null && value.contains("exit")) runOnUiThread(this::finish);
        });
    }

    @Override
    public void onResume() {
        super.onResume();
        attachPdfBridge();
    }

    @Override
    public void onDestroy() {
        if (scanReceiver != null) {
            try {
                unregisterReceiver(scanReceiver);
            } catch (Exception ignored) {
                /* receiver sudah dilepas */
            }
        }
        super.onDestroy();
    }

    private void attachPdfBridge() {
        WebView webView = getBridge() == null ? null : getBridge().getWebView();
        if (webView == null) return;
        webView.removeJavascriptInterface("MentariAndroid");
        webView.addJavascriptInterface(new PdfStore(), "MentariAndroid");
    }

    private final class PdfStore {
        @JavascriptInterface
        public String savePdf(String name, String base64) {
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                if (bytes == null || bytes.length < 5) return "gagal";
                String safe = (name == null ? "struk.pdf" : name).replaceAll("[^A-Za-z0-9._-]", "-");
                if (!safe.toLowerCase().endsWith(".pdf")) safe = safe + ".pdf";
                Uri uri = storePdf(safe, bytes);
                runOnUiThread(() -> openPdf(uri));
                return "ok";
            } catch (Exception ignored) {
                return "gagal";
            }
        }

        @JavascriptInterface
        public String shareJpg(String name, String base64) {
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                if (bytes == null || bytes.length < 5) return "gagal";
                String safe = (name == null ? "struk.jpg" : name).replaceAll("[^A-Za-z0-9._-]", "-");
                safe = safe.replaceAll("(?i)\\.pdf$", "");
                if (!safe.toLowerCase().endsWith(".jpg")) safe = safe + ".jpg";
                File dir = new File(getCacheDir(), "struk");
                if (!dir.exists() && !dir.mkdirs()) return "gagal";
                File file = new File(dir, safe);
                try (FileOutputStream out = new FileOutputStream(file)) {
                    out.write(bytes);
                }
                Uri uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".fileprovider", file);
                runOnUiThread(() -> shareImage(uri));
                return "ok";
            } catch (Exception ignored) {
                return "gagal";
            }
        }

        @JavascriptInterface
        public String bluetoothReady() {
            if (Build.VERSION.SDK_INT >= 31) {
                boolean connect = checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
                boolean scan = checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED;
                if (!connect || !scan) {
                    runOnUiThread(() -> requestPermissions(new String[]{Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_SCAN}, 47));
                    return "izin";
                }
            }
            BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
            if (adapter == null) return "tidak-ada";
            return adapter.isEnabled() ? "ok" : "mati";
        }

        @JavascriptInterface
        public String printerList() {
            JSONArray list = new JSONArray();
            BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
            if (adapter == null || !"ok".equals(bluetoothReady())) return list.toString();
            try {
                for (BluetoothDevice device : adapter.getBondedDevices()) addPrinter(list, device);
                for (BluetoothDevice device : foundPrinters.values()) addPrinter(list, device);
            } catch (SecurityException ignored) {
                return list.toString();
            }
            return list.toString();
        }

        @JavascriptInterface
        public String startScan() {
            String ready = bluetoothReady();
            if (!"ok".equals(ready)) return ready;
            BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
            if (adapter == null) return "tidak-ada";
            try {
                if (adapter.isDiscovering()) adapter.cancelDiscovery();
                foundPrinters.clear();
                return adapter.startDiscovery() ? "ok" : "gagal";
            } catch (SecurityException ignored) {
                return "izin";
            }
        }

        @JavascriptInterface
        public String printText(String address, String text) {
            String ready = bluetoothReady();
            if (!"ok".equals(ready)) return "izin".equals(ready) ? "Izinkan Bluetooth, lalu cetak lagi." : "Nyalakan Bluetooth di HP.";
            if (address == null || address.trim().isEmpty()) return "Pilih printer di Setting terlebih dahulu.";
            BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
            if (adapter == null) return "HP ini tidak memiliki Bluetooth.";
            BluetoothSocket socket = null;
            try {
                if (adapter.isDiscovering()) adapter.cancelDiscovery();
                BluetoothDevice device = adapter.getRemoteDevice(address);
                socket = device.createRfcommSocketToServiceRecord(SPP);
                socket.connect();
                OutputStream out = socket.getOutputStream();
                out.write(slipBytes(text == null ? "" : text));
                out.flush();
                return "ok";
            } catch (Exception ignored) {
                return "Printer tidak menerima struk. Nyalakan printer, lalu pilih lagi di Setting.";
            } finally {
                if (socket != null) {
                    try {
                        socket.close();
                    } catch (Exception ignored) {
                        /* sambungan sudah ditutup */
                    }
                }
            }
        }
    }

    private void addPrinter(JSONArray list, BluetoothDevice device) {
        try {
            String address = device.getAddress();
            if (address == null) return;
            for (int index = 0; index < list.length(); index += 1) {
                if (address.equals(list.getJSONObject(index).optString("id"))) return;
            }
            String name = device.getName();
            JSONObject item = new JSONObject();
            item.put("id", address);
            item.put("name", name == null || name.trim().isEmpty() ? "Printer Bluetooth" : name);
            list.put(item);
        } catch (Exception ignored) {
            /* perangkat tanpa nama tetap dilewati */
        }
    }

    private byte[] slipBytes(String text) {
        String body = text.replaceAll("[^\\n\\r\\x20-\\x7E]", " ");
        byte[] chars = body.getBytes(StandardCharsets.US_ASCII);
        byte[] out = new byte[chars.length + 12];
        out[0] = 0x1b;
        out[1] = 0x40;
        out[2] = 0x1b;
        out[3] = 0x20;
        out[4] = 0;
        out[5] = 0x1d;
        out[6] = 0x4c;
        out[7] = 0;
        out[8] = 0;
        System.arraycopy(chars, 0, out, 9, chars.length);
        out[out.length - 3] = 0x1b;
        out[out.length - 2] = 0x64;
        out[out.length - 1] = 1;
        return out;
    }

    private Uri storePdf(String safe, byte[] bytes) throws Exception {
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, safe);
            values.put(MediaStore.Downloads.MIME_TYPE, "application/pdf");
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            Uri item = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (item == null) throw new IllegalStateException("pdf");
            try (OutputStream out = getContentResolver().openOutputStream(item)) {
                if (out == null) throw new IllegalStateException("pdf");
                out.write(bytes);
            }
            values.clear();
            values.put(MediaStore.Downloads.IS_PENDING, 0);
            getContentResolver().update(item, values, null, null);
            return item;
        }
        File dir = new File(getCacheDir(), "pdf");
        if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("pdf");
        File file = new File(dir, safe);
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(bytes);
        }
        return FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", file);
    }

    private void shareImage(Uri uri) {
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType("image/jpeg");
        send.putExtra(Intent.EXTRA_STREAM, uri);
        send.setClipData(ClipData.newRawUri("struk.jpg", uri));
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        String[] packages = { "com.whatsapp", "com.whatsapp.w4b" };
        for (String pkg : packages) {
            Intent targeted = new Intent(send);
            targeted.setPackage(pkg);
            try {
                startActivity(targeted);
                return;
            } catch (ActivityNotFoundException ignored) {
                /* coba paket WhatsApp berikutnya */
            }
        }
        try {
            startActivity(Intent.createChooser(send, "Kirim struk"));
        } catch (ActivityNotFoundException ignored) {
            Toast.makeText(this, "Tidak ada aplikasi untuk mengirim gambar struk.", Toast.LENGTH_LONG).show();
        }
    }

    private void openPdf(Uri uri) {
        Intent view = new Intent(Intent.ACTION_VIEW);
        view.setDataAndType(uri, "application/pdf");
        view.setClipData(ClipData.newRawUri("struk", uri));
        view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivity(Intent.createChooser(view, "Buka atau simpan PDF"));
            Toast.makeText(this, "PDF siap dibuka. Salinan ada di Download.", Toast.LENGTH_LONG).show();
        } catch (ActivityNotFoundException ignored) {
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("application/pdf");
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.setClipData(ClipData.newRawUri("struk", uri));
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            try {
                startActivity(Intent.createChooser(send, "Simpan PDF"));
                Toast.makeText(this, "PDF siap disimpan", Toast.LENGTH_LONG).show();
            } catch (ActivityNotFoundException missing) {
                Toast.makeText(this, "PDF tersimpan, tetapi tidak ada aplikasi pembuka", Toast.LENGTH_LONG).show();
            }
        }
    }
}
