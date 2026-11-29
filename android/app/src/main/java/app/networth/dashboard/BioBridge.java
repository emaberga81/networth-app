package app.networth.dashboard;

import android.annotation.TargetApi;
import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.net.Uri;
import android.os.Build;
import android.os.CancellationSignal;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONObject;

import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Fingerprint unlock for the dashboard page (window.NetWorthNative).
 *
 * The page's data key is encrypted with an AES key that lives in the Android Keystore and
 * can only be used after a fingerprint (or other strong biometric) check. The page never
 * gets the keystore key; it only gets its own data key back after a successful check.
 * If fingerprints are added or removed on the phone, the keystore key becomes invalid and
 * the page falls back to the PIN.
 */
@TargetApi(Build.VERSION_CODES.P) // every call below API 28 is guarded by a version check
public class BioBridge {
    private static final String ALIAS = "networth_bio_key";
    private static final String PREFS = "networth_bio";
    private final Activity act;
    private final WebView web;
    private final String allowedHost;

    BioBridge(Activity act, WebView web, String appUrl) {
        this.act = act;
        this.web = web;
        this.allowedHost = Uri.parse(appUrl).getHost();
    }

    private SharedPreferences prefs() { return act.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    /** Only answer the dashboard itself, not any other page. */
    private boolean fromApp() {
        final String[] url = new String[1];
        final Object lock = new Object();
        act.runOnUiThread(() -> { synchronized (lock) { url[0] = web.getUrl(); lock.notify(); } });
        synchronized (lock) {
            try { if (url[0] == null) lock.wait(1000); } catch (InterruptedException ignored) { }
        }
        try { return url[0] != null && allowedHost != null && allowedHost.equalsIgnoreCase(Uri.parse(url[0]).getHost()); }
        catch (Exception e) { return false; }
    }

    @JavascriptInterface
    public boolean bioAvailable() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return false;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                BiometricManager bm = act.getSystemService(BiometricManager.class);
                return bm != null && bm.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                BiometricManager bm = act.getSystemService(BiometricManager.class);
                return bm != null && bm.canAuthenticate() == BiometricManager.BIOMETRIC_SUCCESS;
            }
            return act.getPackageManager().hasSystemFeature(PackageManager.FEATURE_FINGERPRINT);
        } catch (Exception e) {
            return false;
        }
    }

    @JavascriptInterface
    public boolean bioEnabled() {
        return prefs().contains("ct") && keyExists();
    }

    @JavascriptInterface
    public void bioDisable() {
        prefs().edit().clear().apply();
        try { KeyStore ks = KeyStore.getInstance("AndroidKeyStore"); ks.load(null); ks.deleteEntry(ALIAS); } catch (Exception ignored) { }
    }

    /** Store the page's data key behind a fingerprint check. */
    @JavascriptInterface
    public void bioEnable(final String dataKeyB64, final String reqId) {
        if (!fromApp()) { reply(reqId, false, null, "not allowed"); return; }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) { reply(reqId, false, null, "unsupported"); return; }
        act.runOnUiThread(() -> {
            try {
                SecretKey key = newKey();
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(Cipher.ENCRYPT_MODE, key);
                prompt("Turn on fingerprint", "Confirm with your fingerprint", c, reqId, (cipher) -> {
                    byte[] ct = cipher.doFinal(Base64.decode(dataKeyB64, Base64.NO_WRAP));
                    prefs().edit()
                        .putString("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
                        .putString("ct", Base64.encodeToString(ct, Base64.NO_WRAP)).apply();
                    reply(reqId, true, null, null);
                });
            } catch (Exception e) {
                reply(reqId, false, null, String.valueOf(e.getMessage()));
            }
        });
    }

    /** Give the page its data key back after a fingerprint check. */
    @JavascriptInterface
    public void bioUnlock(final String reqId) {
        if (!fromApp()) { reply(reqId, false, null, "not allowed"); return; }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P || !bioEnabled()) { reply(reqId, false, null, "none"); return; }
        act.runOnUiThread(() -> {
            try {
                KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
                ks.load(null);
                SecretKey key = (SecretKey) ks.getKey(ALIAS, null);
                byte[] iv = Base64.decode(prefs().getString("iv", ""), Base64.NO_WRAP);
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
                prompt("Unlock Net Worth", "Use your fingerprint", c, reqId, (cipher) -> {
                    byte[] dk = cipher.doFinal(Base64.decode(prefs().getString("ct", ""), Base64.NO_WRAP));
                    reply(reqId, true, Base64.encodeToString(dk, Base64.NO_WRAP), null);
                });
            } catch (KeyPermanentlyInvalidatedException e) {
                bioDisable();
                reply(reqId, false, null, "invalidated");
            } catch (Exception e) {
                reply(reqId, false, null, String.valueOf(e.getMessage()));
            }
        });
    }

    private interface OnCipher { void run(Cipher c) throws Exception; }

    private void prompt(String title, String subtitle, Cipher cipher, String reqId, OnCipher ok) {
        BiometricPrompt.Builder b = new BiometricPrompt.Builder(act).setTitle(title).setSubtitle(subtitle);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) b.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG);
        b.setNegativeButton("Use PIN", act.getMainExecutor(), (d, w) -> reply(reqId, false, null, "cancel"));
        b.build().authenticate(new BiometricPrompt.CryptoObject(cipher), new CancellationSignal(), act.getMainExecutor(),
            new BiometricPrompt.AuthenticationCallback() {
                @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult r) {
                    try { ok.run(r.getCryptoObject().getCipher()); }
                    catch (Exception e) { reply(reqId, false, null, String.valueOf(e.getMessage())); }
                }
                @Override public void onAuthenticationError(int code, CharSequence msg) {
                    reply(reqId, false, null, code == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED || code == BiometricPrompt.BIOMETRIC_ERROR_CANCELED ? "cancel" : String.valueOf(msg));
                }
            });
    }

    private boolean keyExists() {
        try { KeyStore ks = KeyStore.getInstance("AndroidKeyStore"); ks.load(null); return ks.containsAlias(ALIAS); }
        catch (Exception e) { return false; }
    }

    private SecretKey newKey() throws Exception {
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        KeyGenParameterSpec.Builder spec = new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true);
        kg.init(spec.build());
        return kg.generateKey();
    }

    private void reply(String reqId, boolean ok, String val, String err) {
        try {
            final String js = "window.__nwBio&&window.__nwBio(" + JSONObject.quote(reqId) + "," + ok + ","
                + (val == null ? "null" : JSONObject.quote(val)) + "," + (err == null ? "null" : JSONObject.quote(err)) + ")";
            act.runOnUiThread(() -> web.evaluateJavascript(js, null));
        } catch (Exception ignored) { }
    }
}
