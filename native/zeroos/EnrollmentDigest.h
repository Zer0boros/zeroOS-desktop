// Authenticate the installer's canonical enrollment envelope without interpreting
// its 128-bit APFS volume IDs in a different JSON number implementation.
#ifndef ZEROOS_ENROLLMENT_DIGEST_H
#define ZEROOS_ENROLLMENT_DIGEST_H
#include <CommonCrypto/CommonDigest.h>
#include <CommonCrypto/CommonHMAC.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

enum { EnrollmentMaxBytes = 65536, EnrollmentHexLength = 64 };

static void enrollmentHex(const unsigned char bytes[32], char output[65]) {
    static const char digits[] = "0123456789abcdef";
    for (size_t i = 0; i < 32; ++i) {
        output[2 * i] = digits[bytes[i] >> 4];
        output[2 * i + 1] = digits[bytes[i] & 15];
    }
    output[64] = 0;
}

static bool authenticateEnrollment(const unsigned char *raw, size_t length,
                                   const unsigned char key[32], char digest[65]) {
    static const char prefix[] = "{\"body\":";
    static const char separator[] = ",\"mac\":\"";
    static const char suffix[] = "\"}\n";
    // The string terminator is part of the domain. The signed canonical body ends in LF.
    static const char domain[] = "zeroos/installed-enrollment/v2";
    const size_t trailer = sizeof separator - 1 + EnrollmentHexLength + sizeof suffix - 1;
    digest[0] = 0;
    if (length > EnrollmentMaxBytes || length < sizeof prefix - 1 + 2 + trailer)
        return false;
    const size_t end = length - trailer;
    if (memcmp(raw, prefix, sizeof prefix - 1) || raw[sizeof prefix - 1] != '{' ||
        raw[end - 1] != '}' || memcmp(raw + end, separator, sizeof separator - 1) ||
        memcmp(raw + length - (sizeof suffix - 1), suffix, sizeof suffix - 1))
        return false;
    CCHmacContext hmac;
    unsigned char hash[CC_SHA256_DIGEST_LENGTH];
    char expected[65];
    CCHmacInit(&hmac, kCCHmacAlgSHA256, key, 32);
    CCHmacUpdate(&hmac, domain, sizeof domain);
    CCHmacUpdate(&hmac, raw + sizeof prefix - 1, end - (sizeof prefix - 1));
    CCHmacUpdate(&hmac, "\n", 1);
    CCHmacFinal(&hmac, hash);
    memset_s(&hmac, sizeof hmac, 0, sizeof hmac);
    enrollmentHex(hash, expected);
    if (timingsafe_bcmp(expected, raw + end + sizeof separator - 1, EnrollmentHexLength))
        return false;
    CC_SHA256(raw, (CC_LONG)length, hash);
    enrollmentHex(hash, digest);
    return true;
}
#endif
