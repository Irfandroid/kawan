/** Pick a chat-capable Ollama model; embedding and rerank models cannot answer. */
export function pickChatModel(names: string[]): string {
  const isEmbedding = /embed|bge|minilm|e5-|rerank/i
  const chat = names.filter((name) => name && !isEmbedding.test(name))
  return chat[0] ?? ''
}
