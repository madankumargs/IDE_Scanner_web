import ExtensionListChecker from "./ExtensionListChecker";
import styles from "./checker.module.css";

export const metadata = {
  title: "Check extension versions",
  description: "Check exact extension versions against published security assessments.",
};

export default function ExtensionCheckPage() {
  return <main className={styles.page}>
    <p className={styles.eyebrow}>Public extension checker</p>
    <h1>Check extension versions</h1>
    <p>Paste up to 30 extension IDs and exact versions to check their published assessments.</p>
    <p className={styles.notice}>This checker does not distinguish VS Code Marketplace from Open VSX. Verify the registry in the full report before relying on an assessment.</p>
    <ExtensionListChecker />
    <p><a className={styles.policyLink} href="/workspace?view=capabilities">Open Team capability policy</a> · Sign-in and an appropriate team role may be required.</p>
  </main>;
}
