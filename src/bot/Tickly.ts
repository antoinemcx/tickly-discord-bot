import type { TodoistApiClient } from "@services/todoist/TodoistApiClient";
import type { Configuration } from "@src/config";
import type {
  Locale,
  PermissionResolvable,
  WebhookMessageCreateOptions,
} from "discord.js";
import type { SlashCommand } from "./commands/core/SlashCommand";
import type { CommandHandler } from "./handlers/CommandHandler";
import type { EventHandler } from "./handlers/EventHandler";
import type { TranslationHandler } from "./handlers/TranslationHandler";
import { TodoistRequestError } from "@doist/todoist-api-typescript";
import { UnauthorizedError } from "@services/todoist/errors/UnauthorizedError";
import { displayCustom, displayInfo, displaySuccess, pink } from "@src/utils/logger";

import {
  ActivityType,
  AllowedMentionsTypes,
  Client,
  Events,
  GatewayIntentBits,
  PermissionsBitField,
  WebhookClient,
} from "discord.js";

/**
 * Discord application and unofficial Todoist integration for Discord
 * that interacts with the Discord API, using (/) commands and context
 * menus from guild or user installations.
 */
export class Tickly extends Client {
  private readonly config: Configuration;
  private readonly todoistClient: TodoistApiClient;
  private readonly commandHandler: CommandHandler;
  private readonly eventHandler: EventHandler;
  private readonly translationHandler: TranslationHandler;

  /**
   * Initializes a new bot and creates its Discord client.
   * It also injects the bot instance to the handlers so they can access
   * the client and its business repositories.
   *
   * @param token the bot token from the Discord Developer Portal
   * @param config the bot settings (version, owner ids, etc.)
   * @param todoistClient the Todoist API wrapper to be used for commands
   * @param commandHandler the handler for processing commands
   * @param eventHandler the handler for processing events
   * @param translationHandler the handler for processing translations
   *
   * @throws {ReferenceError} if the bot token is missing in the config
   */
  constructor(
    token: string,
    config: Configuration,
    todoistClient: TodoistApiClient,
    commandHandler: CommandHandler,
    eventHandler: EventHandler,
    translationHandler: TranslationHandler,
  ) {
    if (!token) {
      throw new ReferenceError("Missing bot token in the configuration.");
    }

    super({ // client options
      allowedMentions: {
        parse: [AllowedMentionsTypes.User],
        repliedUser: config.mentionUserInReply,
      },
      intents: [
        GatewayIntentBits.Guilds, // mainly for THREAD_CREATE event
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.DirectMessageReactions,
      ],
    });

    this.token = token;
    this.config = config;
    this.todoistClient = todoistClient;
    this.commandHandler = commandHandler;
    this.eventHandler = eventHandler;
    this.translationHandler = translationHandler;

    /* Inject the bot instance to the handlers */
    this.commandHandler.setClient(this);
    this.eventHandler.setClient(this);
    this.translationHandler.setClient(this);
  }

  /** @returns the settings of this */
  public getConfig() {
    return this.config;
  }

  /** @returns the translation handler of this */
  public getTranslationHandler() {
    return this.translationHandler;
  }

  public getSlashCommands(): Map<string, SlashCommand> {
    return this.commandHandler.getSlashCommands();
  }

  /**
   * Retrieves a slash command by its name.
   * @param commandName the command name
   * @returns the matching command, or undefined when the path is unknown
   */
  public getSlashCommandByName(commandName: string): SlashCommand | undefined {
    const rootCommandName = commandName.trim().split(" ")[0];
    if (!rootCommandName) {
      return undefined;
    }

    const registerableCommands = this.commandHandler.getSlashCommands();
    return registerableCommands.get(rootCommandName);
  }

  /**
   * Sets up commands and event listeners for the client and logs it
   * into Discord.
   * @return a promise that resolves when the client is logged in
   */
  public async start(): Promise<void> {
    /* Load commands, events and i18n files */
    await this.translationHandler.setup();
    await this.commandHandler.setup();
    await this.eventHandler.setup();

    console.log("");
    displayInfo("Logging into Discord...");
    await this.login(this.token!);
    displaySuccess(`Logged in successfully as '${this.user?.username}'.\n`);

    await new Promise<void>((resolve) => {
      this.once(Events.ClientReady, async () => {
        const fetchedApplication = await this.application?.fetch();
        const cachedGuildCount = this.guilds.cache.size;
        const guildInstallCount = fetchedApplication?.approximateGuildCount;
        const userInstallCount = fetchedApplication?.approximateUserInstallCount;

        /* Register slash commands after the bot is ready */
        await this.commandHandler.registerCommands(this.token!, null);
        await this.reloadStatus(guildInstallCount ?? 0, userInstallCount ?? 0);

        console.log("");
        displaySuccess(`\x1B[32m'${this.user?.username}'`
          + " is ready to serve !\x1B[0m 🚀");
        displayCustom(" ㄴ Approximate guilds: " + pink(guildInstallCount)
          + ` (${cachedGuildCount} cached)`);
        displayCustom(` ㄴ Approximate user installs: ${pink(userInstallCount)}\n`);
        resolve();
      });
    });
  }

  /**
   * Load or reload the discord activity of this.
   * If no guild and user counts are provided, it will fetch the current
   * approximate counts from the Discord API.
   *
   * @param guildCount amount of guilds the bot is in
   * @param userCount amount of users the bot is installed for
   */
  public async reloadStatus(guildCount?: number, userCount?: number): Promise<void> {
    if (!this.isReady()) {
      throw new Error("The bot must be ready to reload its status.");
    }
    if (guildCount === undefined || userCount === undefined) {
      const fetchedApplication = await this.application?.fetch();
      guildCount = fetchedApplication?.approximateGuildCount
        ?? this.guilds.cache.size;
      userCount = fetchedApplication?.approximateUserInstallCount ?? 0;
    }

    const userCountText
      = userCount === 1 ? "1 user" : `${userCount.toLocaleString("en-US")} users`;
    const guildCountText
      = guildCount === 1 ? "1 guild" : `${guildCount.toLocaleString("en-US")} guilds`;

    this.user?.setActivity(
      `/help・${userCountText}, ${guildCountText}`,
      { type: ActivityType.Watching },
    );
  }

  /** @returns the link to invite the bot (user install or guild install) */
  public getInviteLink(): string {
    return "https://discord.com/oauth2/authorize?client_id="
      + this.application?.id;
  }

  /**
   * Generates a mention string for a command, using its name and optionally
   * its guild ID if it's a guild command.
   * If the command cannot be found, it falls back to a simple slash command format.
   *
   * @param commandName the name of the command to mention
   * @param guildId the ID of the guild to look in, if applicable
   * @returns a string that mentions the command in Discord
   */
  public async getCommandMention(commandName: string, guildId?: string): Promise<string> {
    /* ID is populated at registration for global commands */
    const fallback = `\`/${commandName}\``;
    if (!guildId) {
      const cachedId = this.getSlashCommandByName(commandName)?.getCommandId();
      if (cachedId) {
        return `</${commandName}:${cachedId}>`;
      }
    }
    if (!this.application) {
      return fallback;
    }

    /* If no ID in cache, fetch the command from the API */
    try {
      const commands = await this.application.commands.fetch({ guildId });
      const command = commands.find(cmd => cmd.name === commandName.split(" ")[0]);
      if (command) {
        return `</${commandName}:${command.id}>`;
      }
    } catch {
      // Do nothing, just return the fallback mention
    }
    return fallback;
  }

  /**
   * Appends a 401 re-authentication hint to `baseMessage` when the error is an
   * `UnauthorizedError` or a raw `TodoistRequestError` with HTTP 401.
   * Returns `baseMessage` unchanged for all other error types.
   */
  public async appendUnauthorizedHint(
    error: unknown,
    baseMessage: string,
    language: Locale,
  ): Promise<string> {
    const isUnauthorized = error instanceof UnauthorizedError
      || (error instanceof TodoistRequestError && error.httpStatusCode === 401);
    if (!isUnauthorized) {
      return baseMessage;
    }
    const logoutCommand = await this.getCommandMention("todoist logout");
    const loginCommand = await this.getCommandMention("todoist login");
    return baseMessage + this.translationHandler.translateCommon(
      language,
      "session.unauthorized-hint",
      { logoutCommand, loginCommand },
    );
  }

  /**
   * Converts a PermissionResolvable array into a string array.
   * @param permissions the bigint permissions to convert.
   * @returns permissions converted into text.
   */
  public static permissionsToText(permissions: PermissionResolvable[]): string[] {
    return permissions.length === 0
      ? []
      : new PermissionsBitField(permissions).toArray();
  }

  /**
   * Sends a Discord webhook message using the bot's username and avatar.
   * Handles WebhookClient instantiation and cleanup to prevent memory leaks.
   *
   * @param webhookUrl the full webhook URL
   * @param options the message options (embeds, content, etc.)
   * @throws {Error} if the webhook request fails
   */
  public async sendWebhookMessage(
    webhookUrl: string,
    options: WebhookMessageCreateOptions,
  ): Promise<void> {
    const webhookClient = new WebhookClient({ url: webhookUrl });
    try {
      await webhookClient.send({
        ...options,
        username: this.user?.username,
        avatarURL: this.user?.displayAvatarURL(),
      });
    } finally {
      webhookClient.destroy();
    }
  }
}
