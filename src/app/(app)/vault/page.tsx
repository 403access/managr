import { queryKeys } from "@/client/query-keys";
import { VaultScreen } from "@/components/screens/vault-screen";
import { Hydrate } from "@/server/hydrate";
import { titled } from "@/server/locale";
import { vaultView } from "@/server/views";

export function generateMetadata() {
  return titled("meta.vault");
}

export default function VaultPage() {
  return (
    <Hydrate queryKey={queryKeys.vault} data={vaultView()}>
      <VaultScreen />
    </Hydrate>
  );
}
