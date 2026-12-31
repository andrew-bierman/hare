import Foundation
import Testing

@testable import HareKit

struct PersonaTests {
	@Test func automaticColoursMatchTheWebHash() {
		// Values computed from the TypeScript FNV-1a hash in packages/definition/src/persona.ts.
		let cases: [(agentID: String, color: PersonaColor)] = [
			("agent-1", .indigo),
			("agent-123", .graphite),
			("test", .graphite),
			("a", .rose),
			("my-agent", .teal),
			("123e4567-e89b-12d3-a456-426614174000", .amber),
			("agent_42", .teal),
		]
		for entry in cases {
			#expect(PersonaColor.automatic(agentID: entry.agentID) == entry.color, "color for \(entry.agentID)")
		}
	}

	@Test func theDefinitionsColourWinsAndAnythingElseIsAutomatic() {
		func resolve(_ definition: JSONValue?) -> PersonaColor {
			PersonaColor.resolve(definition: definition, agentID: "agent-1")
		}
		#expect(resolve(["persona": ["color": "rose"]]) == .rose)
		#expect(resolve(["persona": ["color": "auto"]]) == .indigo)
		#expect(resolve(["persona": ["color": "not-a-colour"]]) == .indigo)
		#expect(resolve(["name": "Hare"]) == .indigo)
		#expect(resolve(nil) == .indigo)
	}
}
