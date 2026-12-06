import { HandoverImportScreen } from "@/components/screens/handover-import-screen";
import { titled } from "@/server/locale";

export function generateMetadata() {
  return titled("handovers.importTitle");
}

export default function HandoverImportPage() {
  return <HandoverImportScreen />;
}
