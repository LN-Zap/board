import { createHmac } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { createSlackAdapter } from '@chat-adapter/slack'
import { afterEach, expect, it, vi } from 'vitest'
import { slack } from '../src/sync/slack.ts'
import { channels } from '../src/sync/fn.ts'
import type { ReceivedEvent } from '../src/sync/provider.ts'

afterEach(() => vi.restoreAllMocks())

function gate() {
  let resolve!: () => void
  const promise = new Promise<void>(r => { resolve = r })
  return { promise, resolve }
}

it('waits for reaction intake registered after the Slack webhook returns', async () => {
  const config = { botToken: 'xoxb-test', botUserId: 'U_BOT', signingSecret: 'test-secret' }
  const lookupStarted = gate()
  const lookup = gate()
  vi.spyOn(Object.getPrototypeOf(createSlackAdapter(config).webClient), 'apiCall').mockImplementation(async (method: unknown) => {
    if (method === 'conversations.replies') {
      lookupStarted.resolve()
      await lookup.promise
      return { ok: true, messages: [] }
    }
    if (method === 'users.info') return { ok: true, user: { id: 'U_HUMAN', name: 'ada' } }
    throw new Error(`Unexpected Slack API call: ${method}`)
  })
  const adapter = createSlackAdapter(config)
  const provider = slack({ adapter }, channels({ C1: 'dev' }))
  const timestamp = String(Math.floor(Date.now() / 1000))
  const body = JSON.stringify({
    type: 'event_callback', team_id: 'T1', event_id: 'Ev1',
    event: { type: 'reaction_added', user: 'U_HUMAN', reaction: 'squirrel',
      item: { type: 'message', channel: 'C1', ts: '100.1' }, event_ts: '102.1' },
  })
  const signature = createHmac('sha256', 'test-secret').update(`v0:${timestamp}:${body}`).digest('hex')
  const request = new Request('https://board.test/webhooks/slack', {
    method: 'POST', body, headers: { 'x-slack-request-timestamp': timestamp, 'x-slack-signature': `v0=${signature}` },
  })
  const intakeStarted = gate()
  const persist = gate()
  const received: ReceivedEvent[] = []
  let acknowledged = false
  const response = provider.receive('slack', request, async (event) => {
    intakeStarted.resolve()
    await persist.promise
    received.push(event)
  }).then(response => {
    acknowledged = true
    return response
  })
  await Promise.race([
    lookupStarted.promise,
    response.then(async response => { throw new Error(`Webhook returned ${response.status}: ${await response.text()}`) }),
  ])
  await setImmediate()
  lookup.resolve()
  await intakeStarted.promise
  await setImmediate()
  try {
    expect(acknowledged).toBe(false)
  } finally {
    persist.resolve()
    await response
  }
  expect((await response).status).toBe(200)
  expect(received).toHaveLength(1)
  expect(received[0]?.event).toMatchObject({ kind: 'reaction', added: true, emoji: 'squirrel', message: '100.1' })
})

/** Slack's request as it sends it to the app's URL: the event in an envelope, signed. */
function webhook(envelope: object) {
  const timestamp = String(Math.floor(Date.now() / 1000))
  const body = JSON.stringify(envelope)
  const signature = createHmac('sha256', 'test-secret').update(`v0:${timestamp}:${body}`).digest('hex')
  return new Request('https://board.test/webhooks/slack', { method: 'POST', body, headers: { 'x-slack-request-timestamp': timestamp, 'x-slack-signature': `v0=${signature}` } })
}

/** The same envelope as a Socket Mode listener forwards it (`runSocketModeListener`): inside its own, with the forwarding secret. */
function forwarded(envelope: object) {
  const body = JSON.stringify({ type: 'socket_event', eventType: 'events_api', body: envelope, timestamp: Date.now() })
  return new Request('https://board.test/webhooks/slack', { method: 'POST', body, headers: { 'x-slack-socket-token': 'forwarding-secret' } })
}

it.each([['a webhook', webhook], ['a Socket Mode listener', forwarded]])("takes Slack's late preview of a link from %s", async (_from, request) => {
  const config = { botToken: 'xoxb-test', botUserId: 'U_BOT', signingSecret: 'test-secret', socketForwardingSecret: 'forwarding-secret' }
  vi.spyOn(Object.getPrototypeOf(createSlackAdapter(config).webClient), 'apiCall').mockImplementation(async (method: unknown) => {
    throw new Error(`Unexpected Slack API call: ${method}`)
  })
  const provider = slack({ adapter: createSlackAdapter(config) }, channels({ C1: 'dev' }))
  const link = 'https://acme.slack.com/archives/C9/p1791322095443859'
  const text = `see <${link}>`
  // Slack unfurls the link a moment after the message, as an edit that keeps its text.
  const envelope = {
    type: 'event_callback', team_id: 'T1', event_id: 'Ev2',
    event: {
      type: 'message', subtype: 'message_changed', channel: 'C1', event_ts: '101.2',
      message: { type: 'message', ts: '101.1', user: 'U_HUMAN', text, attachments: [{ is_msg_unfurl: true, channel_id: 'C9', ts: '1791322095.443859', author_name: 'Ada', text: 'deploys are down' }] },
      previous_message: { type: 'message', ts: '101.1', user: 'U_HUMAN', text },
    },
  }
  const received: ReceivedEvent[] = []

  const response = await provider.receive('slack', request(envelope), async (event) => void received.push(event))

  expect(response.status).toBe(200)
  expect(received.map((one) => one.event)).toMatchObject([
    { kind: 'edited', message: '101.1', linksOnly: true, links: [{ url: link, snapshot: { author: 'Ada', text: 'deploys are down' } }] },
  ])
})
