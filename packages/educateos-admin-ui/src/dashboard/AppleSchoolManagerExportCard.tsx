import { useState } from "react";
import { Banner, Button, LayerCard, Text } from "@cloudflare/kumo";
import { DownloadSimple, Warning } from "@phosphor-icons/react";
import type { RouteResponse } from "@educateos/api-client";
import { useAdminClient } from "../app/AdminClientContext.tsx";
import { useAnnounce } from "../app/Announcer.tsx";
import { errorMessage } from "../app/useLoad.ts";

type Summary = RouteResponse<"admin.oneRosterExportSummary">;
type WarningCode = Summary["warnings"][number]["code"];

/** What each kind of warning means for ASM, said once for however many records it names. */
const WARNING_TEXT: Partial<Record<WarningCode, (n: number) => string>> = {
  "missing-email": (n) => `${n} ${n === 1 ? "person has" : "people have"} no email address, so ASM cannot make a Managed Apple Account for them from this file.`,
  "shared-email": (n) => `${n} ${n === 1 ? "person shares" : "people share"} an email address with someone else; ASM needs each to be unique, so it is left out.`,
  "unknown-grade": (n) => `${n} ${n === 1 ? "student's" : "students'"} grade could not be told from their classes.`,
  "administrator-role": (n) => `${n} ${n === 1 ? "administrator teaches" : "administrators teach"} no class and ${n === 1 ? "is" : "are"} listed as an administrator, a role Apple's template does not list.`,
  "class-without-students": (n) => `${n} ${n === 1 ? "class has" : "classes have"} no students.`,
};

/**
 * Downloads the roster as OneRoster CSV files for Apple School Manager, for a school with no
 * student information system to upload to ASM over SFTP, then says what ASM may refuse in it.
 * Shown only where the console's client can stream a file.
 */
export const AppleSchoolManagerExportCard = () => {
  const client = useAdminClient();
  const announce = useAnnounce();
  const [state, setState] = useState<
    { status: "idle" | "running" } | { status: "done"; summary?: Summary } | { status: "failed"; message: string }
  >({ status: "idle" });
  const download = client.download;
  if (download === undefined) return null;

  const run = async () => {
    setState({ status: "running" });
    try {
      const response = await download("admin.exportOneRoster");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "oneroster-apple-school-manager.zip";
      link.click();
      // After the click has started the download: revoking at once can cancel it in some browsers.
      setTimeout(() => URL.revokeObjectURL(url), 0);
      announce("The Apple School Manager roster is downloading.");
      const summary = await client.call("admin.oneRosterExportSummary").catch(() => undefined);
      setState({ status: "done", ...(summary === undefined ? {} : { summary }) });
    } catch (error) {
      const message = errorMessage(error);
      setState({ status: "failed", message });
      announce(`The roster was not exported. ${message}`);
    }
  };

  const counts = new Map<WarningCode, number>();
  if (state.status === "done") for (const w of state.summary?.warnings ?? []) counts.set(w.code, (counts.get(w.code) ?? 0) + 1);
  const notes = [...counts].flatMap(([code, n]) => WARNING_TEXT[code]?.(n) ?? []);

  return (
    <LayerCard className="flex flex-col gap-3 p-4">
      <Text as="h3" variant="secondary">Export the roster for Apple School Manager</Text>
      <Text variant="secondary">
        OneRoster CSV files of this term's and upcoming classes, their active students and teachers, and the schools, for Apple School Manager to bring into Classroom and Schoolwork. Upload the files to ASM's SFTP server. They hold students' names and emails: keep them under your data rules.
      </Text>
      <div>
        <Button variant="secondary" icon={<DownloadSimple aria-hidden />} loading={state.status === "running"} onClick={() => void run()}>Download OneRoster files</Button>
      </div>
      {notes.length > 0 && (
        <Banner variant="alert" icon={<Warning weight="fill" />} title="Check these before uploading." description={<ul className="list-disc pl-4">{notes.map((n) => <li key={n}>{n}</li>)}</ul>} />
      )}
      {state.status === "failed" && <Banner variant="error" icon={<Warning weight="fill" />} title="The roster was not exported." description={state.message} />}
    </LayerCard>
  );
};
