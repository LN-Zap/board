---
'@vercel/board': patch
---

A board's event stream, local or PostgreSQL, stays open while it waits, and `GET /events` takes a `wait` that is no whole number of milliseconds. The stream asks its feed for the time it has left in seconds, which can come back as a fraction of a millisecond (1.001 seconds is 1000.9999999999999 ms), and Node's `AbortSignal.timeout` refuses one: the stream closed at that idle poll, and a long-poll answered 500. The feed now waits whole milliseconds.
