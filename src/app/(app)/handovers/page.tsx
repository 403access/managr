import { queryKeys } from "@/client/query-keys";
import { HandoversScreen } from "@/components/screens/handovers-screen";
import { Hydrate } from "@/server/hydrate";
import { titled } from "@/server/locale";
import { handoversView } from "@/server/views";

export function generateMetadata() {
  return titled("meta.handovers");
}

export default function HandoversPage() {
  return (
    <Hydrate queryKey={queryKeys.handovers} data={handoversView()}>
      <HandoversScreen />
    </Hydrate>
  );
}
