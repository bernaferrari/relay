package dev.relay.qa.receiver;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Base64;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.CRC32;

/** Deliberately has no field for a message body, code, number or sender. */
final class LabReceipt {
    private static final Pattern ALIAS = Pattern.compile("[a-z][a-z0-9-]{0,47}");
    private static final Pattern HASH = Pattern.compile("[A-Za-z0-9+/]{11}");
    private static final Pattern ENVELOPE = Pattern.compile(
            "Relay QA v1 ([a-z][a-z0-9-]{0,47}) ([0-9a-f]{32}) [0-9]{6} ([0-9a-f]{8})\n([A-Za-z0-9+/]{11})");

    private final String alias;
    private final String nonce;

    private LabReceipt(String alias, String nonce) {
        this.alias = alias;
        this.nonce = nonce;
    }

    static boolean validAlias(String value) {
        if (value == null || !ALIAS.matcher(value).matches()) return false;
        int digits = 0;
        for (int i = 0; i < value.length(); i++) {
            if (Character.isDigit(value.charAt(i)) && ++digits > 3) return false;
        }
        return true;
    }

    /** Validate the complete lab envelope. The fixture digits are never extracted. */
    static LabReceipt parse(String message, String expectedAlias, String appHash) {
        if (message == null || message.length() > 140 || !validAlias(expectedAlias)
                || appHash == null || !HASH.matcher(appHash).matches()) return null;
        Matcher match = ENVELOPE.matcher(message);
        if (!match.matches() || !expectedAlias.equals(match.group(1))
                || !appHash.equals(match.group(4))) return null;
        // The exact format is ASCII. Stop before the space preceding the checksum.
        CRC32 checksum = new CRC32();
        int end = match.start(3) - 1;
        for (int i = 0; i < end; i++) checksum.update(message.charAt(i));
        if (checksum.getValue() != Long.parseLong(match.group(3), 16)) return null;
        return new LabReceipt(expectedAlias, match.group(2));
    }

    String body() {
        // Both values were validated against restricted ASCII alphabets above.
        return "{\"alias\":\"" + alias + "\",\"nonce\":\"" + nonce + "\"}";
    }

    static String appHash(String packageName, String signingCertificateHex) {
        try {
            byte[] input = (packageName + " " + signingCertificateHex)
                    .getBytes(StandardCharsets.UTF_8);
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(input);
            return Base64.getEncoder().withoutPadding().encodeToString(digest).substring(0, 11);
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("SHA-256 is unavailable", impossible);
        }
    }
}
