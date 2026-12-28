---
'@vercel/board': patch
---

A Slack sync whose events a Socket Mode listener forwards (`socketForwardingSecret` on the adapter) takes the preview Slack adds to a message link a moment later, as a webhook's does. The board read that preview only from a webhook's own envelope, and a forwarded event carries Slack's envelope inside the listener's, so the link kept no snapshot and no `message.linked` came. Taking a preview away is read the same way.
