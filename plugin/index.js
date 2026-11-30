import { createBlockKitGuard } from './guard.js';

const plugin = {
  id: 'slack-blockkit-guard',
  name: 'Slack Block Kit Guard',
  description:
    'Pre-send validator and mrkdwn linter for Slack Block Kit tool calls. No-op on plain-text Slack replies.',

  register(api) {
    if (!api || typeof api.on !== 'function') return;
    if (api.registrationMode && api.registrationMode !== 'full') return;

    const handler = createBlockKitGuard({
      pluginConfig: api.pluginConfig,
      logger: api.logger
    });

    api.on('before_tool_call', handler);
    api.logger?.info?.('slack-blockkit-guard registered before_tool_call hook');
  }
};

export default plugin;
