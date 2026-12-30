import Foundation
import Testing

@testable import HareKit

private actor RecordingTransport: HTTPTransport {
	private var responder: @Sendable (URLRequest) -> (Int, Data, [String: String])
	private(set) var requests: [URLRequest] = []

	init(_ responder: @escaping @Sendable (URLRequest) -> (Int, Data, [String: String])) {
		self.responder = responder
	}

	nonisolated func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		let (status, data, headers) = await handle(request)
		let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!
		return (data, response)
	}

	private func handle(_ request: URLRequest) -> (Int, Data, [String: String]) {
		requests.append(request)
		return responder(request)
	}
}

struct AttachmentModelTests {
	@Test func userMessageEncodesTextAndFileParts() {
		let file = FileAttachment(
			url: "https://hare.test/api/v1/orgs/o1/agents/a1/files/file_12345678",
			mediaType: "application/pdf",
			filename: "report.pdf"
		)
		let combined = UIMessage.user("Summarize this", files: [file], id: "m1")
		#expect(combined.text == "Summarize this")
		#expect(combined.fileParts == [file])
		#expect(combined.parts.count == 2)

		let fileOnly = UIMessage.user("", files: [file], id: "m2")
		#expect(fileOnly.text.isEmpty)
		#expect(fileOnly.fileParts == [file])
		#expect(fileOnly.parts.count == 1)
	}

	@Test func limitsResolveExtensionsSanitizeNamesAndDecodeDataURLs() {
		#expect(AttachmentLimits.resolveMediaType(filename: "data.csv", declaredMediaType: nil) == "text/csv")
		#expect(AttachmentLimits.resolveMediaType(filename: "index.ts", declaredMediaType: "video/mp2t") == "text/typescript")
		#expect(AttachmentLimits.resolveMediaType(filename: "bad.exe", declaredMediaType: "application/x-msdownload") == nil)
		#expect(AttachmentLimits.sanitizeFilename("../../secret\n.txt", mediaType: "text/plain") == "secret.txt")
		#expect(AttachmentLimits.sanitizeFilename("", mediaType: "application/pdf") == "attachment.pdf")
		#expect(AttachmentLimits.formatSize(1536) == "1.5 KB")
		let decoded = AttachmentLimits.decodeDataURL("data:text/plain;base64,aGVsbG8=")
		#expect(decoded?.mediaType == "text/plain")
		#expect(decoded?.data == Data("hello".utf8))
	}

	@Test func apiClientUploadsMultipartAndScopesDownloadAuthToSameOrigin() async throws {
		let base = URL(string: "https://hare.test")!
		let store = InMemoryTokenStore(TokenSet(accessToken: "at-file", refreshToken: nil, expiresAt: .distantFuture))
		let uploadedJSON = """
		{"id":"file_11111111-1111-1111-1111-111111111111","filename":"notes.md","mediaType":"text/markdown","size":7,"url":"https://hare.test/api/v1/orgs/o1/agents/a1/files/file_11111111-1111-1111-1111-111111111111","workspacePath":"/workspace/uploads/file_11111111-1111-1111-1111-111111111111/notes.md","createdAt":"2026-12-27T00:00:00.000Z"}
		"""
		let transport = RecordingTransport { request in
			if request.httpMethod == "POST", request.url?.path == "/api/v1/orgs/o1/agents/a1/files" {
				return (200, Data(uploadedJSON.utf8), ["Content-Type": "application/json"])
			}
			return (200, Data("# Hello".utf8), ["Content-Type": "text/markdown"])
		}
		let client = APIClient(baseURL: base, store: store, transport: transport)
		let uploaded = try await client.uploadFile(
			orgId: "o1", agentId: "a1", filename: "notes.md", mediaType: "text/markdown", data: Data("# Hello".utf8))
		#expect(uploaded.id == "file_11111111-1111-1111-1111-111111111111")
		#expect(uploaded.mediaType == "text/markdown")

		let uploadRequest = try #require(await transport.requests.first)
		#expect(uploadRequest.value(forHTTPHeaderField: "Authorization") == "Bearer at-file")
		#expect(uploadRequest.value(forHTTPHeaderField: "Content-Type")?.hasPrefix("multipart/form-data; boundary=") == true)
		let bodyString = String(decoding: uploadRequest.httpBody ?? Data(), as: UTF8.self)
		#expect(bodyString.contains("filename=\"notes.md\""))
		#expect(bodyString.contains("# Hello"))

		// Same-origin /api/v1 file download carries Bearer token.
		let (sameOriginData, _) = try await client.downloadFile(url: URL(string: uploaded.url)!)
		#expect(sameOriginData == Data("# Hello".utf8))
		let sameOriginReq = try #require(await transport.requests.last)
		#expect(sameOriginReq.value(forHTTPHeaderField: "Authorization") == "Bearer at-file")

		// External origin must NEVER receive Hare's Bearer token.
		_ = try await client.downloadFile(url: URL(string: "https://cdn.other.example/img.png")!)
		let externalReq = try #require(await transport.requests.last)
		#expect(externalReq.value(forHTTPHeaderField: "Authorization") == nil)

		// data: URL decodes locally without hitting the transport.
		let requestCountBefore = await transport.requests.count
		let (inlineData, inlineType) = try await client.downloadFile(url: URL(string: "data:text/plain;base64,aGk=")!)
		#expect(inlineData == Data("hi".utf8))
		#expect(inlineType == "text/plain")
		#expect(await transport.requests.count == requestCountBefore)
	}

	@Test func decodeDataURLRejectsMalformedInputsAndFormatSizeScales() throws {
		#expect(AttachmentLimits.decodeDataURL("https://example.com/a.txt") == nil)
		#expect(AttachmentLimits.decodeDataURL("data:text/plain") == nil)
		#expect(AttachmentLimits.decodeDataURL("data:text/plain;base64,abc") == nil)
		#expect(AttachmentLimits.decodeDataURL("data:text/plain,%ZZ") == nil)

		let plain = try #require(AttachmentLimits.decodeDataURL("data:text/plain,hello%20world"))
		#expect(plain.mediaType == "text/plain")
		#expect(plain.data == Data("hello world".utf8))

		let defaultType = try #require(AttachmentLimits.decodeDataURL("data:,hi"))
		#expect(defaultType.mediaType == "text/plain")
		#expect(defaultType.data == Data("hi".utf8))

		let aliasedUpper = try #require(
			AttachmentLimits.decodeDataURL("data:Image/JPG;charset=utf-8;BASE64,aGk=")
		)
		#expect(aliasedUpper.mediaType == "image/jpeg")
		#expect(aliasedUpper.data == Data("hi".utf8))

		let emptyBase64 = try #require(AttachmentLimits.decodeDataURL("data:text/plain;base64,"))
		#expect(emptyBase64.mediaType == "text/plain")
		#expect(emptyBase64.data.isEmpty)

		#expect(AttachmentLimits.formatSize(-1) == "0 B")
		#expect(AttachmentLimits.formatSize(0) == "0 B")
		#expect(AttachmentLimits.formatSize(512) == "512 B")
		#expect(AttachmentLimits.formatSize(1024) == "1.0 KB")
		#expect(AttachmentLimits.formatSize(102_400) == "100 KB")
		#expect(AttachmentLimits.formatSize(1024 * 1024) == "1.0 MB")
		#expect(AttachmentLimits.formatSize(100 * 1024 * 1024) == "100 MB")

		#expect(AttachmentLimits.resolveMediaType(filename: ".env", declaredMediaType: nil) == nil)
		#expect(AttachmentLimits.resolveMediaType(filename: "dir/Report.MD/", declaredMediaType: nil) == "text/markdown")
		#expect(AttachmentLimits.sanitizeFilename("a\\b\\my \"file\"\r\n.txt", mediaType: "text/plain") == "my file.txt")
	}

	@Test func multipartFormDataEncodesFieldsFilesAndEscapesQuotes() {
		var form = MultipartFormData(boundary: "test-boundary")
		form.addFile(
			name: "file",
			filename: "a\"b\\c\r\n.txt",
			mediaType: "text/plain",
			data: Data("payload".utf8)
		)
		form.addField(name: "note", value: "hello")
		let body = String(decoding: form.finalize(), as: UTF8.self)
		#expect(form.contentType == "multipart/form-data; boundary=test-boundary")
		#expect(body.contains("--test-boundary\r\n"))
		#expect(body.contains("filename=\"a\\\"b\\\\c.txt\""))
		#expect(body.contains("Content-Type: text/plain\r\n\r\npayload\r\n"))
		#expect(body.contains("name=\"note\"\r\n\r\nhello\r\n"))
		#expect(body.hasSuffix("--test-boundary--\r\n"))
	}
}

@MainActor
struct ChatSessionAttachmentTests {
	@Test func stagesUploadsAndSendsFilePartsOverWebSocket() async throws {
		let agent = FakeAgent()
		let defaults = TestDefaults.make()
		let uploaded = UploadedFile(
			id: "file_22222222-2222-2222-2222-222222222222",
			filename: "data.csv",
			mediaType: "text/csv",
			size: 7,
			url: "https://hare.test/api/v1/orgs/o1/agents/a1/files/file_22222222-2222-2222-2222-222222222222",
			workspacePath: "/workspace/uploads/file_22222222-2222-2222-2222-222222222222/data.csv",
			createdAt: "2026-12-27T00:00:00.000Z"
		)
		let session = ChatSession(
			agentID: "agent-1",
			connector: { await agent.connect() },
			uploader: { filename, mediaType, _ in
				#expect(filename == "data.csv")
				#expect(mediaType == "text/csv")
				return uploaded
			},
			defaults: defaults,
			retryDelay: { _ in .milliseconds(1) }
		)
		let task = Task { await session.run() }
		defer { task.cancel() }
		await eventually { await agent.latest != nil }
		let socket = try #require(await agent.latest)
		await socket.push(["type": "cf_agent_chat_messages", "messages": []])
		await socket.push(["type": "cf_agent_identity", "name": "agent-1.u1", "agent": "hare-chat"])
		await eventually { session.status == .connected }

		try session.addPendingAttachment(filename: "data.csv", mediaType: nil, data: Data("a,b\n1,2".utf8))
		#expect(session.pendingAttachments.count == 1)
		#expect(session.canSendDraft)

		session.draft = "Analyze this CSV"
		await session.send()

		#expect(session.draft.isEmpty)
		#expect(session.pendingAttachments.isEmpty)
		let sentFrame = try #require(await socket.sent("cf_agent_use_chat_request").last)
		let body = try #require(sentFrame["init"]?["body"]?.string.flatMap(JSONValue.parse))
		let lastMessage = try #require(body["messages"]?.array?.last)
		let decoded = try ChatSession.decode(UIMessage.self, from: lastMessage)
		#expect(decoded.text == "Analyze this CSV")
		#expect(decoded.fileParts == [uploaded.fileAttachment])
	}

	@Test func keepsDraftAndAttachmentsWhenUploadFails() async throws {
		let agent = FakeAgent()
		let session = ChatSession(
			agentID: "agent-1",
			connector: { await agent.connect() },
			uploader: { _, _, _ in
				throw APIError.server(status: 400, error: "BAD_REQUEST", message: "Unsupported file.")
			},
			defaults: TestDefaults.make(),
			retryDelay: { _ in .milliseconds(1) }
		)
		let task = Task { await session.run() }
		defer { task.cancel() }
		await eventually { await agent.latest != nil }
		let socket = try #require(await agent.latest)
		await socket.push(["type": "cf_agent_chat_messages", "messages": []])
		await socket.push(["type": "cf_agent_identity", "name": "agent-1.u1", "agent": "hare-chat"])
		await eventually { session.status == .connected }

		try session.addPendingAttachment(filename: "notes.txt", mediaType: "text/plain", data: Data("hi".utf8))
		session.draft = "Check this"
		await session.send()

		#expect(session.draft == "Check this")
		#expect(session.pendingAttachments.count == 1)
		#expect(session.notice == "Unsupported file.")
		#expect(await socket.sent("cf_agent_use_chat_request").isEmpty)
	}
}
