export default function Home() {
  return (
    <main>
      <h1>Your WhatsApp agent is deployed</h1>
      <p>
        Point a Watahub webhook at <code>/webhook</code> on this domain, with the event{' '}
        <code>whatsapp.message.received</code> and the secret you set as <code>WATAHUB_WEBHOOK_SECRET</code>.
      </p>
    </main>
  )
}
