package dev.relay.qa.receiver;

import org.junit.Test;

import static org.junit.Assert.*;

public class LabReceiptTest {
    private static final String HASH = "hnNLc+a9bvN";
    private static final String NONCE = "0123456789abcdef0123456789abcdef";
    // Fixed cross-runtime vectors from the Node broker's crc32 implementation.
    private static final String MESSAGE = "Relay QA v1 west-1 " + NONCE + " 003976 3c830d46\n" + HASH;

    @Test public void hashesThePackageAndSignerExactly() {
        assertEquals(HASH, LabReceipt.appHash("dev.relay.qa.receiver", "0123456789abcdef"));
    }

    @Test public void returnsOnlyTheScopedReceipt() {
        String expected = "{\"alias\":\"west-1\",\"nonce\":\"" + NONCE + "\"}";
        assertEquals(expected, LabReceipt.parse(MESSAGE, "west-1", HASH).body());
        assertEquals(expected, LabReceipt.parse(
                MESSAGE.replace("003976 3c830d46", "555555 23e08605"), "west-1", HASH).body());
    }

    @Test public void rejectsCorruptionAndRequiresZeroPaddedLowercaseChecksums() {
        String padded = MESSAGE.replace("003976 3c830d46", "000013 07d7ca2e");
        assertNotNull(LabReceipt.parse(padded, "west-1", HASH));
        for (String invalid : new String[] {
                MESSAGE.replace("003976", "003975"),
                MESSAGE.replace(NONCE, "f" + NONCE.substring(1)),
                MESSAGE.replace("3c830d46", "3c830d47"),
                MESSAGE.replace("3c830d46", "3C830D46"),
                MESSAGE.replace(" 3c830d46", ""),
                padded.replace("07d7ca2e", "7d7ca2e")
        }) assertNull(LabReceipt.parse(invalid, "west-1", HASH));
    }

    @Test public void requiresTheWholeExactLabEnvelope() {
        for (String invalid : new String[] {
                null, "", "Your login code is 003976\n" + HASH, " " + MESSAGE, MESSAGE + "\n",
                MESSAGE + " extra", MESSAGE + MESSAGE, MESSAGE.replace("\n", "\r\n"),
                MESSAGE.replace("QA", "qa"), MESSAGE.replace("v1", "v2"),
                MESSAGE.replace("003976", "03976"), MESSAGE.replace("003976", "0003976"),
                MESSAGE.replace("003976", "0０3976"), MESSAGE.replace("003976", "003 976"),
                MESSAGE.replace(NONCE, NONCE.substring(1)), MESSAGE.replace(NONCE, NONCE + "0"),
                MESSAGE.replace(NONCE, NONCE.toUpperCase(java.util.Locale.ROOT)),
                MESSAGE.replace(NONCE, NONCE.replace('a', 'g')),
                MESSAGE.replace("west-1", "west-2"), MESSAGE.replace(HASH, "abcdefghijk"),
                MESSAGE.replace(HASH, ""), MESSAGE.replace("\n", " ")
        }) assertNull(LabReceipt.parse(invalid, "west-1", HASH));
        assertNull(LabReceipt.parse(MESSAGE, "west-2", HASH));
        assertNull(LabReceipt.parse(MESSAGE, "west-1", null));
        assertNull(LabReceipt.parse(MESSAGE, "west-1", "hnNLc+a9bvX"));
    }

    @Test public void sharesTheBrokersPublicAliasLimits() {
        for (String valid : new String[] {"a", "lab-a0-1-2", "a".repeat(48)}) {
            assertTrue(LabReceipt.validAlias(valid));
        }
        for (String invalid : new String[] {
                "", "0", "-west", "WEST", "west-1234", "w1-2-3-4", "w0😀", "a".repeat(49),
                "west-1\n", "west_1", "west 1", "west.1", " west-1", "w\u0000"
        }) assertFalse(LabReceipt.validAlias(invalid));
        assertFalse(LabReceipt.validAlias(null));
    }
}
