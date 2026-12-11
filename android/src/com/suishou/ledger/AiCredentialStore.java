package com.suishou.ledger;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.regex.Pattern;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class AiCredentialStore {
    private static final String PROVIDER = "AndroidKeyStore";
    private static final String KEY_ALIAS = "suishou-ledger-ai-credential-v1";
    private static final String CIPHER = "AES/GCM/NoPadding";
    private static final Pattern TOKEN = Pattern.compile("[\\x21-\\x7E]{1,4096}");
    private static final String ENDPOINT = "endpoint";
    private static final String IV = "iv";
    private static final String CIPHERTEXT = "ciphertext";
    private static final String SLOT_PREFIX = "endpoint-v2.";

    private final SharedPreferences preferences;

    AiCredentialStore(Context context) {
        preferences = context.getSharedPreferences("ai-credential", Context.MODE_PRIVATE);
    }

    synchronized boolean hasKey(String endpoint) {
        try {
            return credentialSlot(endpoint) != null && loadKeyStore().containsAlias(KEY_ALIAS);
        } catch (GeneralSecurityException | IOException | RuntimeException error) {
            return false;
        }
    }

    synchronized boolean saveKey(String endpoint, String value) {
        if (value == null || value.length() > 4096) {
            return false;
        }
        String token = value.trim();
        if (!TOKEN.matcher(token).matches()) {
            return false;
        }
        byte[] plaintext = token.getBytes(StandardCharsets.UTF_8);
        try {
            Cipher cipher = Cipher.getInstance(CIPHER);
            KeyStore keyStore = loadKeyStore();
            SecretKey key = (SecretKey) keyStore.getKey(KEY_ALIAS, null);
            if (key == null) {
                KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER);
                generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                        KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                        .setKeySize(256)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setRandomizedEncryptionRequired(true)
                        .build());
                key = generator.generateKey();
            }
            cipher.init(Cipher.ENCRYPT_MODE, key);
            cipher.updateAAD(endpoint.getBytes(StandardCharsets.UTF_8));
            byte[] ciphertext = cipher.doFinal(plaintext);
            String hashedEndpoint = fingerprint(endpoint);
            String slot = SLOT_PREFIX + hashedEndpoint + ".";
            SharedPreferences.Editor edit = preferences.edit()
                    .putString(slot + IV, encode(cipher.getIV()))
                    .putString(slot + CIPHERTEXT, encode(ciphertext));
            if (matchesLegacyEndpoint(hashedEndpoint)) {
                edit.remove(ENDPOINT).remove(IV).remove(CIPHERTEXT);
            }
            return commit(edit, slot + IV, slot + CIPHERTEXT, ENDPOINT, IV, CIPHERTEXT);
        } catch (GeneralSecurityException | IOException | RuntimeException error) {
            return false;
        } finally {
            Arrays.fill(plaintext, (byte) 0);
        }
    }

    synchronized String readKey(String endpoint) {
        try {
            String slot = credentialSlot(endpoint);
            if (slot == null) {
                return null;
            }
            String encodedIv = preferences.getString(slot + IV, null);
            String encodedCiphertext = preferences.getString(slot + CIPHERTEXT, null);
            SecretKey key = (SecretKey) loadKeyStore().getKey(KEY_ALIAS, null);
            if (key == null) {
                return null;
            }
            Cipher cipher = Cipher.getInstance(CIPHER);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, Base64.decode(encodedIv, Base64.NO_WRAP)));
            cipher.updateAAD(endpoint.getBytes(StandardCharsets.UTF_8));
            byte[] plaintext = cipher.doFinal(Base64.decode(encodedCiphertext, Base64.NO_WRAP));
            try {
                String token = new String(plaintext, StandardCharsets.UTF_8);
                return TOKEN.matcher(token).matches() ? token : null;
            } finally {
                Arrays.fill(plaintext, (byte) 0);
            }
        } catch (GeneralSecurityException | IOException | RuntimeException error) {
            return null;
        }
    }

    synchronized boolean clearKey(String endpoint) {
        try {
            String hashedEndpoint = fingerprint(endpoint);
            String slot = SLOT_PREFIX + hashedEndpoint + ".";
            SharedPreferences.Editor edit = preferences.edit().remove(slot + IV).remove(slot + CIPHERTEXT);
            if (matchesLegacyEndpoint(hashedEndpoint)) {
                edit.remove(ENDPOINT).remove(IV).remove(CIPHERTEXT);
            }
            return commit(edit, slot + IV, slot + CIPHERTEXT, ENDPOINT, IV, CIPHERTEXT);
        } catch (GeneralSecurityException | RuntimeException error) {
            return false;
        }
    }

    synchronized boolean clearLegacyKey() {
        try {
            return commit(preferences.edit().remove(ENDPOINT).remove(IV).remove(CIPHERTEXT), ENDPOINT, IV, CIPHERTEXT);
        } catch (RuntimeException error) {
            return false;
        }
    }

    private boolean commit(SharedPreferences.Editor edit, String... affected) {
        String[] former = new String[affected.length];
        for (int index = 0; index < affected.length; index++) {
            former[index] = preferences.getString(affected[index], null);
        }
        if (edit.commit()) {
            return true;
        }
        SharedPreferences.Editor restore = preferences.edit();
        for (int index = 0; index < affected.length; index++) {
            if (former[index] == null) {
                restore.remove(affected[index]);
            } else {
                restore.putString(affected[index], former[index]);
            }
        }
        restore.commit();
        return false;
    }

    private String credentialSlot(String endpoint) throws GeneralSecurityException {
        String hashedEndpoint = fingerprint(endpoint);
        String slot = SLOT_PREFIX + hashedEndpoint + ".";
        if (preferences.contains(slot + IV) && preferences.contains(slot + CIPHERTEXT)) {
            return slot;
        }
        return matchesLegacyEndpoint(hashedEndpoint) && preferences.contains(IV) && preferences.contains(CIPHERTEXT)
                ? "" : null;
    }

    private boolean matchesLegacyEndpoint(String hashedEndpoint) {
        return hashedEndpoint.equals(preferences.getString(ENDPOINT, null));
    }

    private static String fingerprint(String endpoint) throws GeneralSecurityException {
        return encode(MessageDigest.getInstance("SHA-256").digest(endpoint.getBytes(StandardCharsets.UTF_8)));
    }

    private static KeyStore loadKeyStore() throws GeneralSecurityException, IOException {
        KeyStore keyStore = KeyStore.getInstance(PROVIDER);
        keyStore.load(null);
        return keyStore;
    }

    private static String encode(byte[] data) {
        return Base64.encodeToString(data, Base64.NO_WRAP);
    }
}
