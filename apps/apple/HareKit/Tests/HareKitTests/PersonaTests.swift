import Foundation
import Testing

@testable import HareKit

struct PersonaTests {
	@Test func autoPicksMatchTheWebHash() {
		// Values computed from the TypeScript FNV-1a hash in packages/definition/src/persona.ts.
		let cases: [(agentID: String, shape: PersonaShape, color: PersonaColor, temperament: PersonaTemperament)] = [
			("agent-1", .bot, .indigo, .cheerful),
			("agent-123", .orb, .graphite, .cheerful),
			("test", .orb, .graphite, .focused),
			("a", .bot, .rose, .cheerful),
			("my-agent", .ghost, .teal, .cheerful),
			("123e4567-e89b-12d3-a456-426614174000", .ghost, .amber, .focused),
			("agent_42", .orb, .teal, .cheerful),
		]
		for entry in cases {
			let look = PersonaChoice.resolve(agentID: entry.agentID)
			#expect(look.shape == entry.shape, "shape for \(entry.agentID)")
			#expect(look.color == entry.color, "color for \(entry.agentID)")
			#expect(look.temperament == entry.temperament, "temperament for \(entry.agentID)")
		}
	}

	@Test func explicitAxesWinAndAutomaticAxesStillHash() {
		let look = PersonaChoice(shape: .ghost, color: nil, temperament: .calm).look(for: "agent-1")
		#expect(look.shape == .ghost)
		#expect(look.temperament == .calm)
		// The automatic colour axis hashes exactly as the fully automatic look does.
		#expect(look.color == PersonaChoice.resolve(agentID: "agent-1").color)
	}

	@Test func choiceRoundTripsThroughJSON() {
		let choice = PersonaChoice(shape: .pebble, color: .teal, temperament: nil)
		let encoded = try! JSONEncoder().encode(choice)
		let decoded = try! JSONDecoder().decode(PersonaChoice.self, from: encoded)
		#expect(decoded == choice)
		#expect(choice.jsonValue() == .object([
			"shape": .string("pebble"),
			"color": .string("teal"),
			"temperament": .string("auto"),
		]))
	}

	@Test func definitionPersonaReadsAndIgnoresUnknownValues() {
		let definition: JSONValue = .object([
			"persona": .object([
				"shape": .string("ghost"),
				"color": .string("not-a-colour"),
				"temperament": .string("auto"),
			]),
		])
		#expect(PersonaChoice.fromDefinition(definition) == PersonaChoice(shape: .ghost))
		#expect(PersonaChoice.fromDefinition(.object(["name": .string("Hare")])) == nil)
		#expect(PersonaChoice.fromDefinition(.null) == nil)
	}

	@Test func userDefaultsStoreKeepsChoicesPerAgent() {
		let defaults = UserDefaults(suiteName: "PersonaTests.\(UUID().uuidString)")!
		defer { defaults.removePersistentDomain(forName: defaults.persistentDomainName!) }
		let store = UserDefaultsPersonaChoiceStore(defaults: defaults)
		#expect(store.choice(for: "agent-1") == nil)
		store.setChoice(PersonaChoice(shape: .bot, color: .rose), for: "agent-1")
		#expect(store.choice(for: "agent-1") == PersonaChoice(shape: .bot, color: .rose))
		#expect(store.choice(for: "agent-2") == nil)
		store.setChoice(nil, for: "agent-1")
		#expect(store.choice(for: "agent-1") == nil)
		// An all-automatic choice is stored as no choice at all.
		store.setChoice(.automatic, for: "agent-1")
		#expect(store.choice(for: "agent-1") == nil)
	}

	@Test func labelsMatchTheWeb() {
		#expect(PersonaShape.orb.label == "Orb")
		#expect(PersonaColor.graphite.label == "Graphite")
		#expect(PersonaTemperament.calm.label == "Calm: round eyes, slow movement")
		#expect(PersonaTemperament.cheerful.shortLabel == "Cheerful")
		#expect(PersonaState.approval.label == "Needs approval")
		#expect(PersonaState.asleep.label == "Resting")
	}
}
