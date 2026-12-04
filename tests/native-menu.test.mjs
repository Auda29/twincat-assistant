import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = path => readFile(new URL(`../native/IdeHost/${path}`, import.meta.url), 'utf8');

// Source contracts, not proof of shell installation or live menu/tool-window loading.
test('native assistant button uses the existing Other Windows group directly', async () => {
  const vsct = (await source('Commands.vsct')).replace(/<!--[\s\S]*?-->/g, '');
  const button = vsct.match(/<Button\b[^>]*\bid="OpenAssistant"[^>]*>([\s\S]*?)<\/Button>/)?.[1];
  assert.ok(button, 'the tool-window command must be defined');
  assert.match(button, /<Parent\s+guid="guidSHLMainMenu"\s+id="IDG_VS_WNDO_OTRWNDWS1"\s*\/>/);
  assert.equal((button.match(/<Parent\b/g) ?? []).length, 1);
  for (const [group] of vsct.matchAll(/<Group\b[^>]*>[\s\S]*?<\/Group>/g)) {
    assert.doesNotMatch(group, /<Parent\b[^>]*\bid="IDG_VS_WNDO_OTRWNDWS1"/);
  }
  assert.match(button, /<Icon\s+guid="guidAssistantImages"\s+id="AssistantIcon"\s*\/>/);
  assert.match(button, /<ButtonText>TwinCAT Assistant<\/ButtonText>/);

  const packageSource = await source('AssistantPackage.cs');
  const commandGuid = vsct.match(/<GuidSymbol\s+name="guidCommands"\s+value="\{([^}]+)\}"/)?.[1];
  const commandId = vsct.match(/<IDSymbol\s+name="OpenAssistant"\s+value="(0x[\da-f]+)"/i)?.[1];
  assert.ok(commandGuid);
  assert.ok(commandId);
  assert.ok(packageSource.includes(`new CommandID(new Guid("${commandGuid}"), ${commandId})`));
});

test('native assistant button also appears in the TwinCAT menu', async () => {
  const vsct = (await source('Commands.vsct')).replace(/<!--[\s\S]*?-->/g, '');
  assert.match(vsct, /<Group guid="guidCommands" id="TwinCatMenuGroup" priority="0x0610">\s*<Parent guid="guidTwinCatCmdSet" id="IDM_TWINCAT_MENU"\s*\/>\s*<\/Group>/);
  assert.match(vsct, /<GuidSymbol name="guidTwinCatCmdSet" value="\{40ee08e0-8fb4-46e9-baab-100e60019b7b\}">\s*<IDSymbol name="IDM_TWINCAT_MENU" value="0x1001"\s*\/>\s*<\/GuidSymbol>/);
  assert.match(vsct, /<IDSymbol name="TwinCatMenuGroup" value="0x0200"\s*\/>/);
  assert.match(vsct, /<CommandPlacements>\s*<CommandPlacement guid="guidCommands" id="OpenAssistant" priority="0x0100">\s*<Parent guid="guidCommands" id="TwinCatMenuGroup"\s*\/>\s*<\/CommandPlacement>\s*<\/CommandPlacements>/);
});

test('native menu retains its resource name and advances the merge revision', async () => {
  const packageSource = await source('AssistantPackage.cs');
  const revision = Number(packageSource.match(/\[ProvideMenuResource\("Menus\.ctmenu",\s*(\d+)\)\]/)?.[1]);
  assert.ok(revision >= 4, 'Beta 16 must advance the menu revision beyond Beta 15 so TcXaeShell can re-merge the menu on upgrade');
  const hostProps = await source('Host.props');
  assert.match(hostProps, /<ResourceName>Menus\.ctmenu<\/ResourceName>/);
  const fileVersion = hostProps.match(/<FileVersion>([\d.]+)<\/FileVersion>/)?.[1];
  assert.match(fileVersion ?? '', /^\d+\.\d+\.\d+\.\d+$/);
  assert.equal(hostProps.match(/<AssemblyVersion>([\d.]+)<\/AssemblyVersion>/)?.[1], fileVersion);
  const application = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(hostProps.match(/<Version>([^<]+)<\/Version>/)?.[1], application.version);
  for (const architecture of ['X86', 'Amd64']) {
    const manifest = await source(`${architecture}/source.extension.vsixmanifest`);
    assert.equal(manifest.match(/<Identity\b[^>]*\bVersion="([^"]+)"/)?.[1], fileVersion);
  }
});
