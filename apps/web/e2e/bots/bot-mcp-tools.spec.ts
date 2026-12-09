import { expect, test } from "@playwright/test";
import type { BotMcpToolServer } from "@rakazo/contracts";
import { completeOnboarding, openBotSettings, signup } from "../helpers/helpers";

test("an MCP server's tools are switched one by one in bot settings, and all on turns the section back on", async ({
  page,
}) => {
  await signup(page, `bot-mcp-tools-${Date.now()}@rakazo.test`, "password12", "Bot MCP tools");
  await completeOnboarding(page);
  // The server and its tools are stubbed. The test checks what the panel sends each time it saves.
  let mail: BotMcpToolServer = {
    serverId: "server-mail",
    name: "Mail",
    organization: false,
    allBots: true,
    allowAllTools: true,
    allowedTools: [],
  };
  const saves: unknown[] = [];
  const json = (body: unknown) => ({
    contentType: "application/json",
    body: JSON.stringify({ json: body }),
  });
  await page.context().route("**/rpc/botMcpTools/servers", (route) => route.fulfill(json([mail])));
  await page.context().route("**/rpc/botMcpTools/tools", (route) =>
    route.fulfill(
      json([
        { name: "send_email", description: "Send an email" },
        { name: "read_inbox", description: "Read the inbox" },
      ]),
    ),
  );
  await page.context().route("**/rpc/botMcpTools/set", async (route) => {
    const { json: input } = route.request().postDataJSON() as {
      json: { allowAllTools: boolean; allowedTools: string[] };
    };
    saves.push({ allowAllTools: input.allowAllTools, allowedTools: input.allowedTools });
    mail = { ...mail, allowAllTools: input.allowAllTools, allowedTools: input.allowedTools };
    await route.fulfill(json(mail));
  });

  await openBotSettings(page);
  const tools = page.getByTestId("bot-settings-mcp-tools");
  const every = tools.getByRole("switch", { name: "Every Mail tool", exact: true });
  await expect(every).toBeChecked();
  await expect(tools.getByText("apply only to your own conversations with this bot")).toBeVisible();
  await expect(tools.getByRole("switch", { name: "send_email" })).toHaveCount(0);

  await every.press("Space");
  await expect(every).not.toBeChecked();
  const sendEmail = tools.getByRole("switch", { name: "send_email", exact: true });
  const readInbox = tools.getByRole("switch", { name: "read_inbox", exact: true });
  await expect(sendEmail).not.toBeChecked();
  await expect(readInbox).not.toBeChecked();

  await readInbox.press("Space");
  await expect(readInbox).toBeChecked();
  await sendEmail.press("Space");
  // Every tool on is the server's own default again, and there is nothing left to choose.
  await expect(every).toBeChecked();
  await expect(sendEmail).toHaveCount(0);
  expect(saves).toEqual([
    { allowAllTools: false, allowedTools: [] },
    { allowAllTools: false, allowedTools: ["read_inbox"] },
    { allowAllTools: true, allowedTools: [] },
  ]);
});
