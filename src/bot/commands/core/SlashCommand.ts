import type { Tickly } from "@bot/Tickly";
import type { RepositoryFactory } from "@database/repositories/RepositoryFactory";
import type { TodoistApiClient } from "@services/todoist/TodoistApiClient";
import type {
  APIApplicationCommand,
  ChatInputCommandInteraction,
  Locale,
} from "discord.js";
import type { CommandData } from "./BaseCommand";
import type { SubCommand } from "./SubCommand";
import { displayWarning } from "@src/utils/logger";
import { ApplicationCommandOptionType, ApplicationCommandType } from "discord.js";
import { RegisterableBaseCommand } from "./RegisterableBaseCommand";

export enum SlashCommandCategory {
  Bot = "Bot",
  Todoist = "Todoist",
}

/**
 * Base abstraction class for all slash commands.
 * Slash commands (or chat inputs) are executed by the user by typing "/".
 *
 * A slash command can have groups and subcommands to organize commands.
 */
export abstract class SlashCommand extends RegisterableBaseCommand {
  protected abstract readonly category: SlashCommandCategory;
  protected abstract readonly data: Omit<CommandData, "name"> & {
    /* Force name to be set as slash commands names are not localized */
    name: APIApplicationCommand["name"];
  };

  protected readonly type: APIApplicationCommand["type"]
    = ApplicationCommandType.ChatInput;

  /**
   * Optional subcommands attached to this slash command. Subclasses may
   * initialize this in their constructors.
   */
  protected subcommands?: SubCommand[];

  /**
   * The Discord ID of this command, kept once a mention has fetched it so
   * later mentions do not call the API again. Null until then.
   */
  private commandId: string | null = null;

  constructor(
    client: Tickly,
    todoistClient: TodoistApiClient,
    repositories: RepositoryFactory,
  ) {
    super(client, todoistClient, repositories);
  }

  public abstract execute(
    interaction: ChatInputCommandInteraction, language: Locale): Promise<void>;

  /**
   * Retrieves the data and type of the command to register it and logs
   * warnings if any issues are found.
   *
   * The main "description" field is set to the default locale translation,
   * while the "description_localizations" field contains the translations
   * for the other locales. An empty string is used as fallback if no
   * translation is found for the default locale.
   *
   * "name_localizations" is not supported for this project as command names
   * should be the same across all locales to avoid confusion.
   *
   * The options are sorted by required ones first, then optional ones, as
   * required by the discord API.
   *
   * @returns the data to register the command
   */
  public override getData(): CommandData & { type: APIApplicationCommand["type"] } {
    const descriptionFields = this.buildDescriptionFields();
    if (!descriptionFields.description) { // do not throw, just log
      displayWarning(`No translation found for command "${this.data.name}"`
        + ` description in default "`
        + `${this.client.getTranslationHandler().getDefaultLocale()}" locale.`);
    }

    const subCommandOptions = this.subcommands?.map(s => s.getData()) ?? [];
    for (const subCommand of this.subcommands ?? []) {
      if (subCommand.getParentCommandName() !== this.data.name) {
        displayWarning(`SubCommand "${subCommand.getData().name}" parent command`
          + ` name does not match its parent command "${this.data.name}".`);
      }
    }
    const options = this.data.options ?? [];
    for (const option of options) {
      if (option.type === ApplicationCommandOptionType.Subcommand) {
        displayWarning(
          `Command "${this.data.name}" has a subcommand option declared in its `
          + `data, but it should be declared in its "subcommands" attribute.`,
        );
      }
    }
    const localizedOptions = this.localizeOptions(options);

    return {
      ...super.getData(),
      name: this.data.name,
      description: descriptionFields.description,
      description_localizations: descriptionFields.description_localizations,
      options: this.sortOptionsByRequired([
        ...subCommandOptions,
        ...(localizedOptions ?? []),
      ]) as CommandData["options"],
    };
  }

  /** @returns the cached Discord command ID, or null if it was never fetched */
  public getCommandId(): string | null {
    return this.commandId;
  }

  /** Stores the Discord command ID so later mentions skip the API fetch */
  public setCommandId(commandId: string | null): void {
    this.commandId = commandId;
  }

  /** @returns the subcommands of this command */
  public getSubCommands(): SubCommand[] {
    return this.subcommands?.slice() ?? [];
  }

  /** @returns the category of this command, or undefined if none set */
  public getCategory(): string {
    return this.category;
  }
}
