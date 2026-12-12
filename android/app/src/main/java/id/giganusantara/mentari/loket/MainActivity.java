package id.giganusantara.mentari.loket;

import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.core.content.FileProvider;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.FileOutputStream;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WebView webView = getBridge().getWebView();
        webView.addJavascriptInterface(new PdfStore(), "MentariAndroid");
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                webView.evaluateJavascript("window.mentariBack?window.mentariBack():'exit'", value -> {
                    if (value != null && value.contains("exit")) {
                        runOnUiThread(() -> finish());
                    }
                });
            }
        });
    }

    private final class PdfStore {
        @JavascriptInterface
        public String savePdf(String name, String base64) {
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                if (bytes == null || bytes.length < 5) return "gagal";
                String safe = (name == null ? "struk.pdf" : name).replaceAll("[^A-Za-z0-9._-]", "-");
                if (!safe.toLowerCase().endsWith(".pdf")) safe = safe + ".pdf";
                File dir = new File(getCacheDir(), "pdf");
                if (!dir.exists() && !dir.mkdirs()) return "gagal";
                File file = new File(dir, safe);
                try (FileOutputStream out = new FileOutputStream(file)) {
                    out.write(bytes);
                }
                Uri uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".fileprovider", file);
                runOnUiThread(() -> openPdf(uri));
                return "ok";
            } catch (Exception ignored) {
                return "gagal";
            }
        }
    }

    private void openPdf(Uri uri) {
        Intent view = new Intent(Intent.ACTION_VIEW);
        view.setDataAndType(uri, "application/pdf");
        view.setClipData(ClipData.newRawUri("struk", uri));
        view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivity(Intent.createChooser(view, "Buka atau simpan PDF"));
            Toast.makeText(this, "PDF siap dibuka atau disimpan", Toast.LENGTH_LONG).show();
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
                Toast.makeText(this, "PDF gagal dibuka di perangkat ini", Toast.LENGTH_LONG).show();
            }
        }
    }
}
