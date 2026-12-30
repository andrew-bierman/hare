package com.biermancollective.hare.core

/** Where the signed-in user's OAuth tokens live. */
interface TokenStore {
    fun load(): TokenSet?
    fun save(tokens: TokenSet)
    fun clear()
}

/** Simple in-memory [TokenStore] for unit tests and previews. */
class InMemoryTokenStore(initial: TokenSet? = null) : TokenStore {
    @Volatile
    private var current: TokenSet? = initial

    override fun load(): TokenSet? = current

    override fun save(tokens: TokenSet) {
        current = tokens
    }

    override fun clear() {
        current = null
    }
}
