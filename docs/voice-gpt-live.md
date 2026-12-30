# GPT-Live voice calls

Hare can run a voice call on OpenAI's GPT-Live models (`gpt-live-*`), which listen and speak at the same
time and hand work to a backend instead of calling tools themselves. The adapter is
[`gptlive-protocol.ts`](../apps/agents/src/gptlive-protocol.ts) (wire format) and
[`gptlive-session.ts`](../apps/agents/src/gptlive-session.ts) (the call), beside the Gemini Live and
OpenAI Realtime ones. GPT-Live is a different protocol from Realtime, at `/v1/live/sessions`.

> **Not yet run against OpenAI.** It was written from the public docs and is tested against
> [a fake server](../apps/agents/test/gptlive-fake-server.ts) built from the same docs. Do the check below
> with a real key before relying on it.

## Turning it on

It is off until both of these are true:

1. the organization has its own OpenAI key saved in Hare, and
2. the agent's voice mode is **Live** or **Dual-Model** and its live model is `openai/gpt-live-1.2`.

Nothing else changes: the default live model is still Gemini Live and the default mode is still
turn-based.

## How a call works

| GPT-Live | Hare |
| --- | --- |
| `session.start`, then `session.started` | Model, voice, instructions (with memory and recent history) and `delegation: { type: "client" }`, fixed for the call. Audio is PCM16 at 24 kHz both ways; the 16 kHz microphone is resampled. |
| `session.input_transcript.delta`, `session.output_transcript.delta` | Fragments with no turn ids and no end of turn. A turn ends when the other side starts or after 1.2 s of quiet, and is then saved to the thread. |
| `session.output_audio.delta` | Played as it arrives. There is no end-of-speech event: status returns to listening after 0.6 s without audio. |
| `session.delegation.created` | Carries no request. Hare takes what the caller said since the last delegation, runs it as a Think turn on the voice channel, and answers with `session.commentary.append`. The task is not cancelled by talking, interrupting or hanging up. |
| no `response.cancel` | Interrupt tells the client to drop queued audio, sends `session.instructions.append` asking the model to stop, and drops its audio until that is acknowledged or it goes quiet. |
| `session.close`, then `session.closed` | Sent on hang-up; the socket is held up to 5 s for the final `usage.seconds`. |

Both voice modes behave the same on GPT-Live, since every tool call goes through Think. The VAD,
barge-in and transcription settings do not apply: GPT-Live manages turn-taking itself.

## The five-minute check

You need an OpenAI key with GPT-Live access.

**1. The wire format (1 minute, a few cents).**

```sh
OPENAI_API_KEY=sk-... bun scripts/gpt-live-smoke.ts --out ~/.cache/gpt-live-reply.pcm
```

It opens one real session using the adapter's own frames, types "Where is my order 1234?" to the model,
answers the delegation, and closes. Every line should say `PASS`. What to do when one does not:

- `session.start accepted` fails: the message printed is OpenAI's. `invalid_model` means the key has no
  access to the model, or the id changed (`--model` overrides it).
- `delegation raised and answered` fails but speech was received: the model answered by itself. Run it
  again; if it never delegates, the instructions in `GPT_LIVE_DELEGATION_INSTRUCTIONS` need work.
- `no commands refused` fails: the frame named in the error does not match the API. Fix it in
  `gptlive-protocol.ts` and make the fake server refuse the old shape.
- `Server events the adapter ignores` lists anything OpenAI sent that Hare does not read. `info`,
  `session.usage.updated` and acknowledgments are expected there; anything about audio or turns is not.

**2. A real call (4 minutes).** In a deployed or local Hare:

1. Add the OpenAI key to the organization, set an agent's voice mode to Live and its live model to
   `openai/gpt-live-1.2`, and pick a voice.
2. Call the agent from the web app. Say hello: it should answer within a second or so.
3. Ask for something that needs a tool (a web search, a memory lookup). It should say it is on it, keep
   talking if you talk, and then say the result.
4. Talk over it mid-sentence: it should stop. Then press Interrupt mid-sentence: audio should stop at once
   and it should not resume the old sentence.
5. Ask for something slow and hang up before it answers. The result should still appear in the thread.
6. Open the thread: your turns and its turns should be there, in order, once each.

Listen for echo on speakers: the model hearing itself is the likeliest real-world problem, and the reason
barge-in defaults have not been changed.

## Known gaps

- Through a Cloudflare AI Gateway the URL is built the same way as for Realtime, but whether the gateway
  proxies `/v1/live/sessions` has not been tried.
- A delegated request and its reply are each saved twice in the thread: once as the Think turn and once as
  what was said on the call. Dual-Model on Realtime does the same.
- Recent history goes in `instructions`, not `session.input`.
- `speech_eagerness` is left at OpenAI's default, and the settings screens still show VAD and
  transcription fields that GPT-Live ignores.
- Voice seconds are billed by OpenAI to the organization's key and are read (`usageSeconds`) but not shown.
