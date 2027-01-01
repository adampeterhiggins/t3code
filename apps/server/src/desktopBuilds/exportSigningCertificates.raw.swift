// Exports the named code-signing certificates, with their keys, to one password-protected .p12.
// `security export` cannot do this: it writes every identity in the keychain.
//
// Usage: swift exportSigningCertificates.raw.swift <output.p12> <keychain> <name or SHA-1>...
import CryptoKit
import Foundation
import Security

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data((message + "\n").utf8))
  exit(1)
}

func check(_ status: OSStatus, _ action: String) {
  guard status != errSecSuccess else { return }
  let reason = SecCopyErrorMessageString(status, nil) as String? ?? "error \(status)"
  fail("Could not \(action): \(reason)")
}

func readPassword(_ prompt: String) -> String {
  var buffer = [CChar](repeating: 0, count: 512)
  guard readpassphrase(prompt, &buffer, buffer.count, RPP_STDIN) != nil else {
    fail("No password entered.")
  }
  return String(cString: buffer)
}

let arguments = CommandLine.arguments.dropFirst()
guard arguments.count >= 3 else { fail("Expected an output file, a keychain, and certificates.") }
let output = arguments[arguments.startIndex]
let wanted = arguments.dropFirst(2)
guard !FileManager.default.fileExists(atPath: output) else {
  fail("\(output) already exists. Delete it first.")
}

var keychain: SecKeychain?
check(SecKeychainOpen(arguments[arguments.startIndex + 1], &keychain), "open the keychain")

func find(_ query: [CFString: Any]) -> [AnyObject] {
  var result: CFTypeRef?
  let status = SecItemCopyMatching(
    query.merging([
      kSecMatchLimit: kSecMatchLimitAll, kSecReturnRef: true, kSecMatchSearchList: [keychain!],
    ]) { current, _ in current } as CFDictionary, &result)
  if status == errSecItemNotFound { return [] }
  check(status, "read the keychain")
  return result as? [AnyObject] ?? []
}

var items: [AnyObject] = []
var found = Set<String>()
for item in find([kSecClass: kSecClassIdentity]) {
  var certificate: SecCertificate?
  check(SecIdentityCopyCertificate(item as! SecIdentity, &certificate), "read a certificate")
  let data = SecCertificateCopyData(certificate!) as Data
  let hash = Insecure.SHA1.hash(data: data).map { String(format: "%02X", $0) }.joined()
  let name = SecCertificateCopySubjectSummary(certificate!) as String? ?? ""
  guard let match = wanted.first(where: { $0 == hash || $0 == name }), found.insert(match).inserted
  else { continue }
  items.append(item)
  // A Mac without Apple's current intermediate certificate would call this one invalid.
  if let issuer = SecCertificateCopyNormalizedIssuerSequence(certificate!),
    issuer != SecCertificateCopyNormalizedSubjectSequence(certificate!)
  {
    items += find([kSecClass: kSecClassCertificate, kSecAttrSubject: issuer])
  }
}
for name in wanted where !found.contains(name) { fail("No certificate \"\(name)\" on this Mac.") }

let password = readPassword("Choose a password for the file: ")
guard password.count >= 8 else { fail("Use at least 8 characters.") }
guard readPassword("Type it again: ") == password else { fail("The passwords do not match.") }

// macOS may now wait for someone at the screen. Give up even if what started this has died.
alarm(180)

var parameters = SecItemImportExportKeyParameters()
parameters.version = UInt32(SEC_KEY_IMPORT_EXPORT_PARAMS_VERSION)
parameters.passphrase = Unmanaged.passRetained(password as CFString)
var exported: CFData?
check(
  SecItemExport(items as CFArray, .formatPKCS12, [], &parameters, &exported),
  "export the certificates")
guard
  FileManager.default.createFile(
    atPath: output, contents: exported! as Data, attributes: [.posixPermissions: 0o600])
else { fail("Could not write \(output).") }
