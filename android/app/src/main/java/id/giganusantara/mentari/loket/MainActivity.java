package id.giganusantara.mentari.loket;

import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.core.content.FileProvider;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        attachPdfBridge();
        WebView webView = getBridge().getWebView();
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

    @Override
    public void onResume() {
        super.onResume();
        attachPdfBridge();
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
