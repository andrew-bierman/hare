import Foundation
import Testing

@testable import HareKit

struct PersonaTests {
	@Test func automaticColoursFollowTheSharedHashAndAreNeverGraphite() {
		// The FNV-1a hash of packages/definition/src/persona.ts, over the colours after graphite.
		let cases: [(agentID: String, color: PersonaColor)] = [
			("agent-1", .rose),
			("agent-123", .rose),
			("test", .teal),
			("a", .teal),
			("my-agent", .indigo),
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
		#expect(resolve(["persona": ["color": "green"]]) == .green)
		#expect(resolve(["persona": ["color": "graphite"]]) == .graphite)
		#expect(resolve(["persona": ["color": "auto"]]) == .rose)
		#expect(resolve(["persona": ["color": "not-a-colour"]]) == .rose)
		#expect(resolve(["name": "Hare"]) == .rose)
		#expect(resolve(nil) == .rose)
	}

	/// The same picks as the web's `resolvePersona` for these ids.
	@Test func aMascotReplacesTheOrbOnlyWhenTheDefinitionAsksForOne() {
		func resolve(_ definition: JSONValue?) -> PersonaMascot? {
			PersonaMascot.resolve(definition: definition, agentID: "agent-1")
		}
		#expect(resolve(nil) == nil)
		#expect(resolve(["persona": ["color": "green"]]) == nil)
		#expect(resolve(["persona": ["style": "orb", "mascot": "owl"]]) == nil)
		#expect(resolve(["persona": ["style": "mascot", "mascot": "owl"]]) == .owl)
		#expect(resolve(["persona": ["style": "mascot"]]) == PersonaMascot.automatic(agentID: "agent-1"))
		#expect(PersonaMascot.automatic(agentID: "agent-1") == .frog)
	}
}
