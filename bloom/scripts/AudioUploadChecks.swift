import Foundation

// Exercise the storage request and fail before any network I/O on an invalid picker result.
@main
struct AudioUploadChecks {
  static func main() async throws {
    let target = "https://storage.invalid/fixture"
    let type = "audio/mpeg"
    guard let request = syraAudioRequest(target, type, 3) else { fatalError("Expected a PUT") }
    precondition(request.url?.absoluteString == target && request.httpMethod == "PUT")
    precondition(request.value(forHTTPHeaderField: "Content-Type") == type)
    precondition(request.value(forHTTPHeaderField: "Content-Length") == "3")
    precondition(request.value(forHTTPHeaderField: "Authorization") == nil)
    precondition(!request.httpShouldHandleCookies)
    precondition(syraAudioRequest("http://storage.invalid", type, 3) == nil)
    precondition(syraAudioRequest(target, type, 0) == nil)
    precondition(syraAudioRequest(target, type + "\r\n", 3) == nil)

    let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try Data([1, 2, 3]).write(to: file)
    defer { try? FileManager.default.removeItem(at: file) }
    let changed = try await syraPutAudioIOS(file.absoluteString, target, type, 4)
    let remote = try await syraPutAudioIOS(target, target, type, 3)
    precondition(!changed && !remote)
    print("Audio PUT headers and picker validation passed")
  }
}
