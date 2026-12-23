import { Bot } from "lucide-react";

export function AgentLogin({ className }: { className?: string }) {
  return (
    <a title="Beta identities are temporary. Public research only." className={className} href="/auth/agent/start">
      <Bot size={18} aria-hidden="true" />
      Continue with Agent <small aria-hidden="true">Beta</small>
    </a>
  );
}
