import type { Solution } from "./SolutionPage";
export const solutions = {
  developers: {
    eyebrow: "For developers",
    title: "Check a VS Code extension",
    emphasis: "before installing it.",
    intro: "Find the publisher and version, see what the extension can access and compare the changes in an update.",
    promise: "Before installation",
    outcomes: [
      {
        title: "Publisher and version",
        detail:
          "Match the publisher and version in the report to the extension in your editor.",
      },
      {
        title: "Permission changes",
        detail:
          "See whether an update adds access to files, the terminal or the network.",
      },
      {
        title: "Installed extensions",
        detail:
          "Use the CLI to create a portable report without uploading local extension files by default.",
      },
    ],
    steps: [
      {
        title: "Search",
        detail: "Find the extension and select your version.",
      },
      {
        title: "Inspect",
        detail:
          "Check which files, commands and network connections the extension can use.",
      },
      {
        title: "Monitor",
        detail:
          "Compare the next update with the version you approved.",
      },
    ],
    cta: "Find an extension",
    href: "/registry",
  },
  teams: {
    eyebrow: "For engineering teams",
    title: "Review updates",
    emphasis: "as a team.",
    intro: "Assign a reviewer when an extension changes and record who approved or blocked the new version.",
    promise: "From update to approval",
    outcomes: [
      {
        title: "Assigned review",
        detail:
          "Send a teammate the version, changes and review deadline.",
      },
      {
        title: "Update alerts",
        detail:
          "Get an alert when a version changes or review the weekly summary.",
      },
      {
        title: "Approval history",
        detail:
          "Export the review history as CSV or JSON.",
      },
    ],
    steps: [
      {
        title: "Monitor",
        detail: "Choose the installed version to compare future updates against.",
      },
      {
        title: "Review",
        detail: "Assign a reviewer and a due date for the new version.",
      },
      {
        title: "Record",
        detail: "Allow the update, block it or explain why it needs an exception.",
      },
    ],
    cta: "Open workspace",
    href: "/workspace",
    callCta: "Book an intro call",
  },
  security: {
    eyebrow: "For security teams",
    title: "Review the extensions",
    emphasis: "your team uses.",
    intro: "Start with installed versions. Look for new permissions and incomplete scans before approving an update.",
    promise: "Check your inventory",
    outcomes: [
      {
        title: "Version history",
        detail:
          "Each version has its own report. Reopen it to see which checks ran.",
      },
      {
        title: "Audit export",
        detail:
          "Filter and export workspace decisions without exposing delivery credentials.",
      },
      {
        title: "Access review",
        detail:
          "Check whether the extension needs file, command or network access for its job.",
      },
    ],
    steps: [
      {
        title: "Inventory",
        detail:
          "Collect installed extensions locally or begin from a monitored registry list.",
      },
      {
        title: "Triage",
        detail:
          "Check which permissions need review and which checks could not finish.",
      },
      {
        title: "Record the decision",
        detail: "Save the report with your team’s decision.",
      },
    ],
    cta: "Check installed extensions",
    href: "/analyze",
    callCta: "Book an intro call",
  },
  agents: {
    eyebrow: "For AI-agent security",
    title: "Preview access requests",
    emphasis: "from AI tools.",
    intro: "Explore how the IDE prototype represents file access, commands and network requests. It does not enforce permissions on your machine.",
    promise: "Inside the prototype",
    outcomes: [
      {
        title: "Reviewable changes",
        detail:
          "Preview proposed changes before deciding whether to apply them.",
      },
      {
        title: "Explicit network access",
        detail:
          "Review which destinations a tool wants to contact.",
      },
      {
        title: "Request history",
        detail:
          "See which agent or tool made each request.",
      },
    ],
    steps: [
      {
        title: "Choose the requester",
        detail:
          "Identify the agent, extension, or delegated tool making the request.",
      },
      {
        title: "Set the scope",
        detail: "Choose the action, resource, workspace and expiry time.",
      },
      {
        title: "Audit the result",
        detail:
          "See which rule allowed the request, blocked it or asked for approval.",
      },
    ],
    cta: "Explore the IDE preview",
    href: "/ide",
  },
} satisfies Record<string, Solution>;
