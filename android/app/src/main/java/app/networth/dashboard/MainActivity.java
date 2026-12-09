package app.networth.dashboard;

import android.app.Activity;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * Opens the dashboard hosted on GitHub Pages. The page keeps the script URL,
 * key and last data in the WebView's local storage, so it also opens offline.
 */
public class MainActivity extends Activity {

    private WebView web;
    private ValueCallback<Uri[]> fileCb;
    private static final int PICK_FILE = 41;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true); // the picked Nordnet file comes as a content:// link
        // Offline: use the cached page; online: normal HTTP caching (GitHub Pages ~10 min).
        s.setCacheMode(isOnline() ? WebSettings.LOAD_DEFAULT : WebSettings.LOAD_CACHE_ELSE_NETWORK);

        final Uri home = Uri.parse(BuildConfig.APP_URL);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (home.getHost() != null && home.getHost().equalsIgnoreCase(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                return true; // other sites open in the browser
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) showOffline();
            }
        });

        // file picker for <input type=file> (Import from Nordnet)
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (fileCb != null) fileCb.onReceiveValue(null);
                fileCb = cb;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                try { startActivityForResult(Intent.createChooser(i, "Choose the Nordnet file"), PICK_FILE); }
                catch (Exception e) { fileCb = null; return false; }
                return true;
            }
        });

        // fingerprint unlock for the page (window.NetWorthNative)
        web.addJavascriptInterface(new BioBridge(this, web, BuildConfig.APP_URL), "NetWorthNative");

        if (state != null) web.restoreState(state);
        else web.loadUrl(BuildConfig.APP_URL);
    }

    private boolean isOnline() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            NetworkCapabilities nc = cm.getNetworkCapabilities(cm.getActiveNetwork());
            return nc != null && nc.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (Exception e) {
            return true;
        }
    }

    private void showOffline() {
        String html = "<!DOCTYPE html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<style>body{font-family:sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;"
                + "min-height:90vh;margin:0;padding:24px;text-align:center;background:#fff;color:#111418}"
                + "@media(prefers-color-scheme:dark){body{background:#0e1116;color:#eef0f3}}"
                + "button{font-size:16px;padding:12px 24px;border-radius:24px;border:0;background:#257de0;color:#fff;margin-top:16px}</style></head>"
                + "<body><h2>Can't reach the dashboard</h2><p>Check your internet connection and try again.</p>"
                + "<button onclick=\"location.href='" + BuildConfig.APP_URL + "'\">Try again</button></body></html>";
        web.getSettings().setCacheMode(WebSettings.LOAD_DEFAULT);
        web.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == PICK_FILE) {
            if (fileCb != null) fileCb.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(res, data));
            fileCb = null;
            return;
        }
        super.onActivityResult(req, res, data);
    }

    // tell the page when the app goes to the background, so it can lock itself
    @Override
    protected void onPause() { super.onPause(); if (web != null) web.onPause(); }

    @Override
    protected void onResume() { super.onResume(); if (web != null) web.onResume(); }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack(); // menu pages use #links, so Back goes to the previous page
        else super.onBackPressed();
    }
}
