import type { BaseCommand, MessageComponentHandler } from "@bot/commands/core/BaseCommand";
import type { RepositoryFactory } from "@database/repositories/RepositoryFactory";
import type { TodoistApiClient } from "@services/todoist/TodoistApiClient";
import type {
  APIApplicationCommand,
  ChatInputCommandInteraction,
  CommandInteraction,
  Interaction,
  Locale,
} from "discord.js";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { MessageCommand } from "@bot/commands/core/MessageCommand";
import { RegisterableBaseCommand } from "@bot/commands/core/RegisterableBaseCommand";
import { SlashCommand } from "@bot/commands/core/SlashCommand";
import { SubCommand } from "@bot/commands/core/SubCommand";
import { UserCommand } from "@bot/commands/core/UserCommand";
import { Tickly } from "@bot/Tickly";
import {
  displayDetailedError,
  displayError,
  displayInfo,
  displaySuccess,
  generateErrorCode,
  pink,
} from "@src/utils/logger";
import { Events, MessageFlags, REST, Routes } from "discord.js";
import { Handler } from "./Handler";

/**
 * Manage all the commands of a discord application.
 * Retrieve, store and provide access to commands, including (/) commands.
 */
export class CommandHandler extends Handler {
  public static readonly commandsDirectory = join(__dirname, "..", "commands");

  private readonly slashCommands: Map<string, SlashCommand>;
  private subCommandCount: number = 0;
  private readonly messageContextMenuCommands: Map<string, MessageCommand>;
  private readonly userContextMenuCommands: Map<string, UserCommand>;
  private readonly messageComponentHandlers: Map<string, MessageComponentHandler>;

  /**
   * Initialize this with empty state. You must call setClient() and setup()
   * to load the commands and registerSlashCommands() register them.
   * @param todoistClient the Todoist client all the commands will use
   * @param repositories the repository factory all the commands will use
   */
  constructor(
    private readonly todoistClient: TodoistApiClient,
    private readonly repositories: RepositoryFactory,
  ) {
    super();
    this.slashCommands = new Map<string, SlashCommand>();
    this.messageContextMenuCommands = new Map<string, MessageCommand>();
    this.userContextMenuCommands = new Map<string, UserCommand>();
    this.messageComponentHandlers = new Map<string, MessageComponentHandler>();
  }

  public async setup(): Promise<void> {
    if (!this.client) {
      throw new Error("The client is not set for handler.");
    }
    await this.loadCommands();

    /* Handle interactions after the client is ready */
    this.client.once(Events.ClientReady, async () => {
      this.client!.on(
        Events.InteractionCreate,
        interaction => this.handleInteraction(interaction),
      );
    });
  }

  /**
   * Loads all commands from the file system.
   * @returns a promise that resolves when the commands are loaded
   */
  private async loadCommands(): Promise<void> {
    let categoryCount: number = 0;
    this.slashCommands.clear();
    this.messageContextMenuCommands.clear();
    this.userContextMenuCommands.clear();

    try {
      const entries = readdirSync(CommandHandler.commandsDirectory);
      displayInfo("Loading slash commands...");

      for (const entry of entries) {
        const entryPath = join(CommandHandler.commandsDirectory, entry);

        if (statSync(entryPath).isDirectory() && entry !== "core") {
          categoryCount++;
          await this.loadCommandsFromDirectory(entryPath);
        } // else base classes and interfaces ignored
      }
      displaySuccess(`${pink(this.slashCommands.size)} (/) commands`
        + (this.subCommandCount > 0
          ? ` (with ${pink(this.subCommandCount)} subcommands)`
          : "")
        + (this.messageContextMenuCommands.size > 0
          ? `, ${pink(this.messageContextMenuCommands.size)} message commands`
          : "")
        + (this.userContextMenuCommands.size > 0
          ? ` and ${pink(this.userContextMenuCommands.size)} user commands`
          : "")
        + ` loaded in ${pink(categoryCount)} categories.`);
    } catch (e) {
      displayDetailedError("An error happened, no commands were found.", e);
    }
  }

  /**
   * Recursively loads command modules from a directory and its descendants.
   * @param directoryPath absolute path of a directory under the commands root
   */
  private async loadCommandsFromDirectory(directoryPath: string): Promise<void> {
    const entries = readdirSync(directoryPath);

    for (const entry of entries) {
      const entryPath = join(directoryPath, entry);

      if (statSync(entryPath).isDirectory()) {
        await this.loadCommandsFromDirectory(entryPath);
      } else {
        await this.loadCommandModule(entryPath);
      }
    }
  }

  /**
   * Imports a module and stores its default export if it is a BaseCommand class.
   * @param filePath absolute path to a command module file
   */
  private async loadCommandModule(filePath: string): Promise<void> {
    const module = await import(filePath);
    const defaultExport = module.default as unknown;

    if (this.isRegisterableCommand(defaultExport)) {
      this.storeCommand(defaultExport);
    } else if (this.isSubCommand(defaultExport)) {
      this.subCommandCount++;
    } // else ignore
  }

  private isRegisterableCommand(
    constructor: unknown,
  ): constructor is RegisterableCommandConstructor {
    return typeof constructor === "function"
      && constructor.prototype instanceof RegisterableBaseCommand;
  }

  private isSubCommand(constructor: unknown): boolean {
    return typeof constructor === "function"
      && constructor.prototype instanceof SubCommand;
  }

  private storeCommand(constructor: RegisterableCommandConstructor): void {
    if (!this.client) {
      throw new Error("The client is not set for handler.");
    }

    const command = new constructor(
      this.client,
      this.todoistClient,
      this.repositories,
    );

    if (command instanceof SlashCommand) {
      this.slashCommands.set(command.getName(), command);
    } else if (command instanceof MessageCommand) {
      this.messageContextMenuCommands.set(command.getData().name, command);
    } else if (command instanceof UserCommand) {
      this.userContextMenuCommands.set(command.getData().name, command);
    } else {
      throw new TypeError(`Unknown command type for ${command.getName()}`);
    }

    this.collectComponentHandlers(command);
  }

  /**
   * Collects component interaction handlers from a command and its
   * subcommands (if any) into the central registry.
   * @param command the command to collect the handlers from
   */
  private collectComponentHandlers(command: RegisterableBaseCommand): void {
    for (const [id, handler] of command.getMessageComponentHandlers()) {
      this.messageComponentHandlers.set(id, handler);
    }

    if (command instanceof SlashCommand) {
      for (const sub of command.getSubCommands()) {
        for (const [id, handler] of sub.getMessageComponentHandlers()) {
          this.messageComponentHandlers.set(id, handler);
        }
      }
    }
  }

  /**
   * Synchronizes this bot's commands with the Discord API.
   *
   * It replaces all the existing commands with the ones currently loaded
   * in this handler.
   * For commands registered globally, their ID is set for command mentions.
   *
   * @param token the token to authenticate the request to the Discord API
   * @param guildId the guild id to refresh in guild commands
   *                (or nothing for global commands)
   * @throws {Error} if the client is not set for this handler or is not ready
   */
  public async registerCommands(token: string, guildId?: null | string): Promise<void> {
    if (!this.client) {
      throw new Error("The client is not set for handler.");
    } else if (!this.client.isReady()) {
      throw new Error("The client must be ready to register commands.");
    }
    const rest = new REST().setToken(token);
    const commands = Array.from(this.getAllCommands().values());

    try {
      displayInfo("Now refreshing commands "
        + (guildId ? `in guild ${guildId}` : "globally")
        + "...");
      const result = await rest.put(
        guildId
          ? Routes.applicationGuildCommands(this.client.user.id, guildId)
          : Routes.applicationCommands(this.client.user.id),
        { body: commands.map(cmd => cmd.getData()) },
      ) as APIApplicationCommand[];

      if (!guildId && Array.isArray(result)) {
        for (const registeredCmd of result) { // set command IDs
          this.slashCommands.get(registeredCmd.name)?.setCommandId(registeredCmd.id);
        }
      }

      displaySuccess("Application commands reloaded"
        + ` (${commands.length} commands).`);
    } catch (error) {
      displayError(error instanceof Error
        ? `${error.name}: ${error.message}`
        : "Unknown error while refreshing application commands.");
    }
  }

  /**
   * Retrieves all of this' commands
   * @returns all the handler's commands by their name
   */
  public getAllCommands(): Map<string, BaseCommand> {
    return new Map<string, BaseCommand>([
      ...this.messageContextMenuCommands,
      ...this.userContextMenuCommands,
      ...this.slashCommands,
    ]);
  }

  /** @returns the handled slash commands */
  public getSlashCommands(): Map<string, SlashCommand> {
    return this.slashCommands;
  }

  /**
   * Handles a user interaction wheteher it is a slash command, a subcommand,
   * a context menu command, a modal submit or any other type.
   * It handles these in both user and guild application commands contexts.
   *
   * The interaction is handled in the preferred language of the user if
   * configured, otherwise in the interaction locale or in english by default.
   *
   * @param interaction the interaction to handle
   * @returns a promise that resolves when the interaction is handled
   * @throws {Error} if the client is not set for this handler
   */
  private async handleInteraction(interaction: Interaction): Promise<void> {
    let command: BaseCommand | undefined;
    if (!this.client) {
      throw new Error("The client is not set for handler.");
    }

    /* Retrieve the preferred language for commands */
    const language = await this.getUserPreferredLanguage(interaction);

    /* Retrieve the interaction command */
    if (interaction.isChatInputCommand()) {
      command = this.slashCommands.get(interaction.commandName);

      /* Look for subcommands */
      const subCommands = command instanceof SlashCommand
        ? command.getSubCommands()
        : undefined;

      if (subCommands && subCommands.length > 0) {
        command = await this.getSubCommandFromInteraction(
          interaction,
          subCommands,
          language,
        );
      }
    } else if (interaction.isMessageContextMenuCommand()) {
      command = this.messageContextMenuCommands.get(interaction.commandName);
    } else if (interaction.isUserContextMenuCommand()) {
      command = this.userContextMenuCommands.get(interaction.commandName);
    }

    if (interaction.isCommand() && command !== undefined
      /* isCommandRunnable handles runnable errors */
      && this.isCommandRunnable(command, interaction, language)) {
      try {
        await command.execute(interaction, language);
      } catch (error) {
        this.sendInteractionExecutionError(error, command, interaction, language);
      }
    } else if (interaction.isMessageComponent()) {
      const handler = this.messageComponentHandlers.get(interaction.customId);
      if (handler) {
        try {
          await handler(interaction, language);
        } catch (error) {
          displayDetailedError(
            `Unknown error while executing message component handler for ${interaction.customId}`,
            error,
          );
        }
      }
    } // else if not found, let Discord handle the error
  }

  /**
   * Retrieves the preferred language for a user interaction, falling back to the
   * interaction locale or the default one if not found or not supported.
   * @param interaction the interaction to retrieve the user from
   * @returns the preferred language locale code
   */
  private async getUserPreferredLanguage(interaction: Interaction): Promise<Locale> {
    const translationHandler = this.client!.getTranslationHandler();
    const defaultLocale = interaction.locale;
    let language: Locale = defaultLocale;

    try {
      const preferredLanguage = await this.repositories
        .getUserRepository()
        .getUserPreferredLanguage(interaction.user.id);
      language = preferredLanguage?.code ?? defaultLocale;
    } catch {
      // Interaction locale will be used
    }
    if (!translationHandler.getLocales().includes(language)
      || !translationHandler.isSupportedLocale(language)) {
      language = translationHandler.getDefaultLocale();
    }
    return language;
  }

  /**
   * Retrieves a subcommand from a slash command interaction, if any, and handles
   * the errors if the subcommand is not found.
   * @param interaction the slash command interaction
   * @param subCommands the slash command subcommands to look into
   * @param language the language to use in case of error
   * @returns the subcommand to execute, or undefined if not found
   */
  private async getSubCommandFromInteraction(
    interaction: ChatInputCommandInteraction,
    subCommands: SubCommand[],
    language: Locale,
  ): Promise<SubCommand | undefined> {
    let command: SubCommand | undefined;

    try {
      const requestedSubCommandName = interaction.options.getSubcommand(true);
      command = subCommands.find(s => s.getName() === requestedSubCommandName);
    } catch {
      command = undefined; // forces the not found error reply
    }

    if (!command) {
      await interaction.reply({
        content: this.translate(language, "unknownCommand"),
        flags: MessageFlags.Ephemeral,
      });
    }
    return command;
  }

  /**
   * Checks if a a interaction user has the permissions to run a command.
   * If the command is not runnable, it replies with an explicit message.
   *
   * @param command command to be run
   * @param interaction interaction that triggered the command
   * @param language locale code of the response language
   * @returns true if the command is runnable, false if not.
   */
  private isCommandRunnable(
    command: BaseCommand,
    interaction: CommandInteraction,
    language: Locale,
  ): boolean {
    let isRunnable: boolean = false;

    if (command.isAdminOnly // private command
      && !this.client?.getConfig().ownerIds.includes(interaction.user.id)) {
      interaction.reply({
        content: this.translate(language, "privateCommand"),
        flags: MessageFlags.Ephemeral,
      });
    } else if (!command.hasUserPermission(interaction)) { // missing permissions
      const permissionFlags
        = Tickly.permissionsToText(command.userRequiredPermissions);

      interaction.reply({
        content: this.translate(language, "missingPermission.user", {
          required: permissionFlags.map(p => `\`${p}\``).join(", "),
        }),
        flags: MessageFlags.Ephemeral,
      });
    } else if (!command.hasBotPermission(interaction)) { // bot missing permissions
      const permissionFlags
        = Tickly.permissionsToText(command.clientRequiredPermissions);

      interaction.reply({
        content: this.translate(language, "missingPermission.bot", {
          required: permissionFlags.map(p => `\`${p}\``).join(", "),
        }),
        flags: MessageFlags.Ephemeral,
      });
    } else { // command is runnable
      isRunnable = true;
    }

    return isRunnable;
  }

  private sendInteractionExecutionError(
    error: unknown,
    command: BaseCommand | undefined,
    interaction: CommandInteraction,
    language: Locale,
  ) {
    const errorCode = generateErrorCode();
    displayDetailedError(
      `Unknown error while executing ${command?.getName() || ""} command`,
      error,
      errorCode,
    );
    if (interaction.replied || interaction.deferred) {
      interaction.editReply({
        content: this.translate(language, "executionError", {
          errorCode,
        }),
      });
    } else {
      interaction.reply({
        content: this.translate(language, "executionError", {
          errorCode,
        }),
        flags: MessageFlags.Ephemeral,
      });
    }
  }

  private translate(
    language: Locale,
    translationKey: string,
    parameters: Record<string, string> = {},
  ): string {
    return this.client?.getTranslationHandler()
      .translateCommon(
        language,
        `interactionHandling.${translationKey}`,
        parameters,
      ) ?? "Translation error";
  }
}

type RegisterableCommandConstructor = new (
  client: Tickly,
  todoistClient: TodoistApiClient,
  repositories: RepositoryFactory,
) => RegisterableBaseCommand;
