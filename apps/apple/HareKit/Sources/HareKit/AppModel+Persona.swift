import Foundation

extension AppModel {
	/// The colour to show for an agent: automatic until its definition has been read.
	public func personaColor(for agentID: Agent.ID) -> PersonaColor {
		personaColors[agentID] ?? .automatic(agentID: agentID)
	}

	/// The mascot an agent wears, or nil while it has the orb or its definition has not been read.
	public func personaMascot(for agentID: Agent.ID) -> PersonaMascot? {
		personaMascots[agentID]
	}

	/// Reads `persona` from the agent's definition once, or again with `refresh`, such as after a
	/// save. A failed read keeps what was shown, and the next appearance tries again.
	public func loadPersona(for agentID: Agent.ID, refresh: Bool = false) async {
		guard let orgID = selectedOrgID, refresh || personaColors[agentID] == nil else { return }
		guard let read = try? await client.agentDefinition(orgId: orgID, agentId: agentID) else { return }
		personaColors[agentID] = .resolve(definition: read.definition, agentID: agentID)
		personaMascots[agentID] = .resolve(definition: read.definition, agentID: agentID)
	}
}
