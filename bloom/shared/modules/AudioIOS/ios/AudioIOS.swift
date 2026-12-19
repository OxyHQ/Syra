import Foundation

// A presigned PUT authorizes exactly this destination, content type and byte count.
private nonisolated final class AudioUploadDelegate: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

nonisolated func syraAudioRequest(_ url: String, _ mime: String, _ size: Int) -> URLRequest? {
  guard let target = URL(string: url), target.scheme == "https", target.host != nil,
    target.user == nil, target.password == nil, size > 0, !mime.isEmpty,
    mime.rangeOfCharacter(from: .controlCharacters) == nil
  else { return nil }
  var request = URLRequest(url: target, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 300)
  request.httpMethod = "PUT"
  request.httpShouldHandleCookies = false
  request.setValue(mime, forHTTPHeaderField: "Content-Type")
  request.setValue(String(size), forHTTPHeaderField: "Content-Length")
  return request
}

// The picker returns an app-local file copy. Upload it directly, outside the Oxy client.
nonisolated func syraPutAudioIOS(_ file: String, _ url: String, _ mime: String, _ size: Int) async throws -> Bool {
  guard let source = URL(string: file), source.isFileURL,
    let request = syraAudioRequest(url, mime, size)
  else { return false }
  let values = try source.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
  guard values.isRegularFile == true, values.fileSize == size else { return false }

  let configuration = URLSessionConfiguration.ephemeral
  configuration.urlCredentialStorage = nil
  configuration.httpCookieStorage = nil
  configuration.urlCache = nil
  let session = URLSession(configuration: configuration, delegate: AudioUploadDelegate(), delegateQueue: nil)
  defer { session.finishTasksAndInvalidate() }
  let (_, response) = try await session.upload(for: request, fromFile: source)
  guard let http = response as? HTTPURLResponse else { return false }
  return (200...299).contains(http.statusCode)
}
