package com.biermancollective.hare.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
enum class OrgRole {
    @SerialName("owner") OWNER,
    @SerialName("admin") ADMIN,
    @SerialName("member") MEMBER,
}

@Serializable
data class HareUser(
    val id: String,
    val name: String,
    val email: String,
    val image: String? = null,
)

@Serializable
data class Org(
    val id: String,
    val name: String,
    val slug: String,
    val role: OrgRole,
)

@Serializable
data class Me(
    val user: HareUser,
    val orgs: List<Org>,
)

@Serializable
enum class AgentStatus {
    @SerialName("active") ACTIVE,
    @SerialName("suspended") SUSPENDED,
}

@Serializable
data class Agent(
    val id: String,
    val name: String,
    val templateId: String,
    val status: AgentStatus = AgentStatus.ACTIVE,
    val createdAt: String = "2026-12-21T00:00:00.000Z",
    val modelId: String? = null,
    val timezone: String = "UTC",
)

@Serializable
data class AgentsResponse(
    val role: OrgRole,
    val agents: List<Agent>,
)

@Serializable
data class ConnectToken(
    val token: String,
    val agent: String,
    val name: String,
)

@Serializable
data class ApiErrorBody(
    val error: String,
    val message: String,
)
