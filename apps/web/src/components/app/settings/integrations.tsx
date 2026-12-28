import { buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/surfaces";
import type { PersonalTokens } from "@/modules/terminal-tokens/settings";
import { Panel, Row } from "./panels";
import { TokenList, TokenPermissions } from "./tokens";

export function Integrations({ data }: { data: PersonalTokens | null }) {
  const workspace = data && "/app/workspaces/" + data.workspaceId;
  return (
    <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="grid min-w-0 gap-5">
        <Panel title="Connections" icon="layers">
          <Row
            title={
              <>
                GitHub <Badge>Read-only</Badge>
              </>
            }
            hint="Each project has its own repository connection. Only the Owner can manage it."
          >
            <a
              className={buttonVariants({ variant: "outline" })}
              href={workspace ? workspace + "/projects" : "/app"}
            >
              {workspace ? "Open projects" : "Open workspaces"}
            </a>
          </Row>
          <Row
            title="Herdr and Herdr Core"
            hint="Manage enrolled devices in your Personal workspace."
          >
            {workspace && (
              <a
                className={buttonVariants({ variant: "outline" })}
                href={workspace + "/herdr-devices"}
              >
                Open devices
              </a>
            )}
          </Row>
        </Panel>
        <Panel title="Personal project CLI tokens" icon="device">
          {data ? (
            <TokenList {...data} />
          ) : (
            <p className="px-5 py-4">
              You need a Personal workspace to use CLI tokens and Herdr devices.
            </p>
          )}
        </Panel>
      </div>
      <TokenPermissions />
    </div>
  );
}
