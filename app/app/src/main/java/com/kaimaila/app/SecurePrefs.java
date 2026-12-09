package com.kaimaila.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Small native Keystore-backed store for session credentials.
 * The account token is never kept as plaintext in the normal preference file.
 */
public final class SecurePrefs {
    private static final String PREFS = "kaimaila_secure";
    private static final String KEY_ALIAS = "kaimaila_session_aes_v1";
    private static final String TOKEN_KEY = "account_token";
    private static final String AUTH_PROVIDER_KEY = "auth_provider";
    private static final String AUTH_BINDING_KEY = "auth_binding_state";
    private static final String AUTH_EXPIRES_KEY = "auth_expires_at";
    private static final String SEP = ".";

    private SecurePrefs() { }

    private static SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (!ks.containsAlias(KEY_ALIAS)) {
            KeyGenerator gen = KeyGenerator.getInstance(
                    KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            gen.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setRandomizedEncryptionRequired(true)
                    .build());
            gen.generateKey();
        }
        return ((KeyStore.SecretKeyEntry) ks.getEntry(KEY_ALIAS, null)).getSecretKey();
    }

    public static String getAccountToken(Context context) {
        SharedPreferences sp = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String encoded = sp.getString(TOKEN_KEY, "");
        if (encoded == null || encoded.isEmpty()) return "";
        try {
            int split = encoded.indexOf(SEP);
            if (split <= 0 || split >= encoded.length() - 1) throw new IllegalArgumentException("bad token");
            byte[] iv = Base64.decode(encoded.substring(0, split), Base64.NO_WRAP);
            byte[] ciphertext = Base64.decode(encoded.substring(split + 1), Base64.NO_WRAP);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, iv));
            return new String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8);
        } catch (Exception ignored) {
            // A lost/invalid Keystore key must fail closed, never fall back to a corrupted token.
            sp.edit().remove(TOKEN_KEY)
                    .remove(AUTH_PROVIDER_KEY)
                    .remove(AUTH_BINDING_KEY)
                    .remove(AUTH_EXPIRES_KEY)
                    .apply();
            return "";
        }
    }

    public static boolean putAccountToken(Context context, String token) {
        if (token == null || token.isEmpty()) {
            removeAccountToken(context);
            return true;
        }
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            byte[] ciphertext = cipher.doFinal(token.getBytes(StandardCharsets.UTF_8));
            String encoded = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP)
                    + SEP + Base64.encodeToString(ciphertext, Base64.NO_WRAP);
            return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                    .edit().putString(TOKEN_KEY, encoded).commit();
        } catch (Exception ignored) {
            return false;
        }
    }

    public static void removeAccountToken(Context context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit().remove(TOKEN_KEY)
                .remove(AUTH_PROVIDER_KEY)
                .remove(AUTH_BINDING_KEY)
                .remove(AUTH_EXPIRES_KEY)
                .apply();
    }

    /**
     * 保存非秘密的会话来源摘要。真正的会话凭证仍由上面的 Keystore 加密保存；
     * 这里仅用于登录页展示“手机号/微信/QQ”来源和服务端返回的绑定状态。
     */
    public static boolean putAuthState(Context context, String provider,
                                       String bindingState, long expiresAt) {
        String safeProvider = normalizeProvider(provider);
        String safeBinding = bindingState == null ? "account" : bindingState.trim();
        if (safeBinding.length() > 32) safeBinding = safeBinding.substring(0, 32);
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString(AUTH_PROVIDER_KEY, safeProvider)
                .putString(AUTH_BINDING_KEY, safeBinding)
                .putLong(AUTH_EXPIRES_KEY, Math.max(0L, expiresAt))
                .commit();
    }

    public static String getAuthProvider(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getString(AUTH_PROVIDER_KEY, "");
    }

    public static String getAuthBindingState(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getString(AUTH_BINDING_KEY, "");
    }

    public static long getAuthExpiresAt(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getLong(AUTH_EXPIRES_KEY, 0L);
    }

    private static String normalizeProvider(String provider) {
        if ("wechat".equals(provider) || "wechat_openid".equals(provider)) return "wechat";
        if ("qq".equals(provider) || "qq_unionid".equals(provider)) return "qq";
        return "phone";
    }

    /** One-time migration from the old plaintext preference, then erase the old value. */
    public static String migrateLegacyToken(Context context, SharedPreferences legacy) {
        String current = getAccountToken(context);
        if (!current.isEmpty()) return current;
        String old = legacy.getString(TOKEN_KEY, "");
        if (old == null || old.isEmpty()) return "";
        if (!putAccountToken(context, old)) return "";
        legacy.edit().remove(TOKEN_KEY).apply();
        return old;
    }
}
