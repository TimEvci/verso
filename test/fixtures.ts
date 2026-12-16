export const raw = {
  version: 1,
  id: "app-v1",
  title: "App v1",
  repo: "Owner/app",
  app: "http://127.0.0.1:3000",
  evidence: { emails: { file: "app.log", match: 'Sending Email to: (?<to>[^"\\s]+)', label: "Emails" } },
  items: [
    {
      id: "invoices.recipients.send",
      title: "Extra recipients get the invoice",
      pr: 12,
      tags: ["money"],
      setup: { id: "setup", label: "Create the start state", run: 'echo \'{"start":"/a","vars":{"brand":"B"}}\'' },
      steps: ["Open {{brandUrl}}"],
      expect: "Two emails",
      evidence: ["emails"],
      actions: [{ id: "resend", label: "Resend", run: "echo resent" }],
    },
    {
      id: "campaigns.unarchive.reconcile",
      title: "Unarchive releases payouts",
      steps: ["Unarchive"],
      expect: "Released",
    },
  ],
};

export const hash = (input: string) => String(input.length);
