import type { UserRepository } from "@database/repositories/UserRepository";
import type {
  AuthTokenResponse,
  Task,
} from "@doist/todoist-api-typescript";
import type { RedisService } from "@services/cache/RedisService";
import type { UserSessionManager } from "@services/todoist/sessions/UserSessionManager";
import {
  getAuthToken,
  TodoistApi,
  TodoistRequestError,
} from "@doist/todoist-api-typescript";
import { OAuthError } from "@services/todoist/errors/OAuthError";
import { PersistenceError } from "@services/todoist/errors/PersistenceError";
import { TaskNotFoundError } from "@services/todoist/errors/TaskNotFoundError";
import { UserSessionStatus } from "@services/todoist/sessions/UserSession";
import { DueStringSelectionOptions, TodoistApiClient } from "@services/todoist/TodoistApiClient";

jest.mock("@doist/todoist-api-typescript", () => {
  const actual = jest.requireActual("@doist/todoist-api-typescript");
  return {
    ...actual,
    getAuthToken: jest.fn(),
    addTask: jest.fn(),
  };
});

const TEST_CLIENT_ID = "test-client-id";
const TEST_CLIENT_SECRET = "test-client-secret";
const TEST_USER_ID = "test-user-id";
const TEST_ACCESS_TOKEN = "test-access-token";
const AUTHORIZE_BASE_URL = "https://todoist.com/oauth/authorize";

const mockSessionManager: UserSessionManager = {
  getSession: jest.fn(),
  getSessionByOAuthState: jest.fn(),
  createSession: jest.fn(),
  updateSession: jest.fn(),
  deleteSession: jest.fn(),
  pruneExpiredSessions: jest.fn(),
  touchSession: jest.fn().mockResolvedValue(undefined),
};

const mockUserRepository: UserRepository = {
  ensureUserExists: jest.fn().mockResolvedValue(undefined),
} as unknown as UserRepository;

const mockRedisService = {
  isAvailable: jest.fn(),
  get: jest.fn(),
  set: jest.fn(),
  delete: jest.fn(),
};

let todoistApiClientMock: TodoistApiClient;
let todoistClientWithRedis: TodoistApiClient;

beforeEach(() => {
  // Arrange
  jest.clearAllMocks();

  // Reset default implementations for mockRedisService after clearAllMocks
  mockRedisService.isAvailable.mockReturnValue(true);
  mockRedisService.get.mockResolvedValue(null);
  mockRedisService.set.mockResolvedValue(undefined);
  mockRedisService.delete.mockResolvedValue(undefined);

  todoistApiClientMock = new TodoistApiClient(
    TEST_CLIENT_ID,
    TEST_CLIENT_SECRET,
    mockSessionManager,
    mockUserRepository,
  );
  todoistClientWithRedis = new TodoistApiClient(
    TEST_CLIENT_ID,
    TEST_CLIENT_SECRET,
    mockSessionManager,
    mockUserRepository,
    undefined,
    mockRedisService as unknown as RedisService,
  );
});

describe("TodoistApiClient", () => {
  describe("getSessionByUserId", () => {
    it("should return user session for valid user ID", async () => {
      // Arrange
      const expectedSession = {
        userId: TEST_USER_ID,
        accessToken: TEST_ACCESS_TOKEN,
      };
      mockSessionManager.getSession = jest.fn().mockResolvedValue(
        expectedSession,
      );

      // Act
      const session = await todoistApiClientMock.getSessionByUserId(TEST_USER_ID);

      // Assert
      expect(mockSessionManager.getSession).toHaveBeenCalledWith(TEST_USER_ID);
      expect(session).toEqual(expectedSession);
    });

    it("should return undefined for non-existent user ID", async () => {
      // Arrange
      const userId = "non-existent-user-id";
      mockSessionManager.getSession = jest.fn().mockResolvedValue(undefined);

      // Act
      const session = await todoistApiClientMock.getSessionByUserId(userId);

      // Assert
      expect(mockSessionManager.getSession).toHaveBeenCalledWith(userId);
      expect(session).toBeUndefined();
    });
  });

  describe("getSessionByOAuthState", () => {
    it("should return user session for valid OAuth state", async () => {
      // Arrange
      const oauthState = "test-oauth-state";
      const expectedSession = {
        userId: TEST_USER_ID,
        accessToken: TEST_ACCESS_TOKEN,
      };
      mockSessionManager.getSessionByOAuthState
        = jest.fn().mockResolvedValue(expectedSession);

      // Act
      const session
        = await todoistApiClientMock.getSessionByOAuthState(oauthState);

      // Assert
      expect(mockSessionManager.getSessionByOAuthState)
        .toHaveBeenCalledWith(oauthState);
      expect(session).toEqual(expectedSession);
    });

    it("should return undefined for non-existent OAuth state", async () => {
      // Arrange
      const oauthState = "non-existent-oauth-state";
      mockSessionManager.getSessionByOAuthState
        = jest.fn().mockResolvedValue(undefined);

      // Act
      const session
        = await todoistApiClientMock.getSessionByOAuthState(oauthState);

      // Assert
      expect(mockSessionManager.getSessionByOAuthState)
        .toHaveBeenCalledWith(oauthState);
      expect(session).toBeUndefined();
    });
  });

  describe("clearUserSession", () => {
    it("should call deleteSession with the correct userId", async () => {
      // Arrange
      mockSessionManager.deleteSession
        = jest.fn().mockResolvedValue(undefined);

      // Act
      await todoistApiClientMock.clearUserSession(TEST_USER_ID);

      // Assert
      expect(mockSessionManager.deleteSession).toHaveBeenCalledWith(
        TEST_USER_ID,
      );
    });

    it("should throw if session delete fails", async () => {
      // Arrange
      const error = new PersistenceError("Database error");
      mockSessionManager.deleteSession = jest.fn().mockRejectedValue(error);

      // Act & Assert
      await expect(todoistApiClientMock.clearUserSession(TEST_USER_ID))
        .rejects
        .toThrow(error);
    });

    it("should delete the Redis cache key when redisService is available", async () => {
      // Arrange
      mockSessionManager.deleteSession = jest.fn().mockResolvedValue(undefined);

      // Act
      await todoistClientWithRedis.clearUserSession(TEST_USER_ID);

      // Assert
      expect(mockSessionManager.deleteSession).toHaveBeenCalledWith(TEST_USER_ID);
      expect(mockRedisService.delete).toHaveBeenCalledWith(
        `tickly:access_token:${TEST_USER_ID}`,
      );
    });

    it("should not call redisService.delete when no redisService is provided", async () => {
      // Arrange
      mockSessionManager.deleteSession = jest.fn().mockResolvedValue(undefined);

      // Act & Assert
      await expect(
        todoistApiClientMock.clearUserSession(TEST_USER_ID),
      ).resolves.toBeUndefined();
      expect(mockRedisService.delete).not.toHaveBeenCalled();
    });
  });

  describe("pruneExpiredSessions", () => {
    it("should call pruneExpiredSessions on the session manager", async () => {
      // Arrange
      mockSessionManager.pruneExpiredSessions
        = jest.fn().mockResolvedValue(undefined);

      // Act
      await todoistApiClientMock.pruneExpiredSessions();

      // Assert
      expect(mockSessionManager.pruneExpiredSessions).toHaveBeenCalled();
    });

    it("should throw if expired sessions delete fails", async () => {
      // Arrange
      const error = new PersistenceError("Database error");
      mockSessionManager.pruneExpiredSessions
        = jest.fn().mockRejectedValue(error);

      // Act & Assert
      await expect(todoistApiClientMock.pruneExpiredSessions())
        .rejects
        .toThrow(error);
    });
  });

  describe("createOAuthAuthorizationUrl", () => {
    it("should generate the authorization URL", async () => {
      // Arrange
      const expectedAuthorizationUrlPattern = new RegExp(
        `^${AUTHORIZE_BASE_URL}\\?client_id=${TEST_CLIENT_ID}`
        + "&scope=data:read_write&state=.+$",
      );
      mockSessionManager.createSession = jest.fn().mockResolvedValue(undefined);

      // Act
      const url
        = await todoistApiClientMock.createOAuthAuthorizationUrl(TEST_USER_ID);

      // Assert
      expect(url).toMatch(expectedAuthorizationUrlPattern);
    });

    it("should create a new session if one doesn't exist", async () => {
      // Arrange
      mockSessionManager.getSession = jest.fn().mockResolvedValue(undefined);
      mockSessionManager.createSession = jest.fn().mockResolvedValue(undefined);

      // Act
      const _url
        = await todoistApiClientMock.createOAuthAuthorizationUrl(TEST_USER_ID);

      // Assert
      expect(mockSessionManager.getSession).toHaveBeenCalledWith(TEST_USER_ID);
      expect(mockSessionManager.createSession).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: TEST_USER_ID,
          status: UserSessionStatus.Pending,
          oauthState: expect.any(String),
        }),
      );
    });

    it("should replace existing session if one exists", async () => {
      // Arrange
      const existingSession = {
        userId: TEST_USER_ID,
        accessToken: "old-access-token",
      };
      mockSessionManager.getSession = jest.fn().mockResolvedValue(
        existingSession,
      );
      mockSessionManager.updateSession = jest.fn().mockResolvedValue(undefined);

      // Act
      const _url
        = await todoistApiClientMock.createOAuthAuthorizationUrl(TEST_USER_ID);

      // Assert
      expect(mockSessionManager.getSession).toHaveBeenCalledWith(TEST_USER_ID);
      expect(mockSessionManager.updateSession).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: TEST_USER_ID,
          status: UserSessionStatus.Pending,
          oauthState: expect.any(String),
        }),
      );
    });

    it("should throw if session persistence fails", async () => {
      // Arrange
      const error = new PersistenceError("Database error");
      mockSessionManager.getSession = jest.fn().mockResolvedValue(undefined);
      mockSessionManager.createSession = jest.fn().mockRejectedValue(error);

      // Act & Assert
      await expect(todoistApiClientMock.createOAuthAuthorizationUrl(
        TEST_USER_ID,
      )).rejects.toThrow(error);
    });

    it("should append the user locale to the URL state", async () => {
      // Arrange
      const locale = "fr";
      mockSessionManager.getSession = jest.fn().mockResolvedValue(undefined);
      mockSessionManager.createSession = jest.fn().mockResolvedValue(undefined);

      // Act
      const url = await todoistApiClientMock.createOAuthAuthorizationUrl(
        TEST_USER_ID,
        locale,
      );

      // Assert
      const urlState = new URL(url).searchParams.get("state") ?? "";
      const storedState = (mockSessionManager.createSession as jest.Mock)
        .mock
        .calls[0][0]
        .oauthState as string;
      expect(urlState).toBe(`${storedState}|${locale}`);
      expect(storedState).not.toContain("|");
    });

    it("should use the CSRF token as-is in the URL state when no locale is provided", async () => {
      // Arrange
      mockSessionManager.getSession = jest.fn().mockResolvedValue(undefined);
      mockSessionManager.createSession = jest.fn().mockResolvedValue(undefined);

      // Act
      const url = await todoistApiClientMock.createOAuthAuthorizationUrl(
        TEST_USER_ID,
      );

      // Assert
      const urlState = new URL(url).searchParams.get("state") ?? "";
      const storedState = (mockSessionManager.createSession as jest.Mock)
        .mock
        .calls[0][0]
        .oauthState as string;
      expect(urlState).toBe(storedState);
    });
  });

  describe("exchangeOAuthCodeForAccessToken", () => {
    const mockedGetAuthToken = getAuthToken as jest.MockedFunction<typeof getAuthToken>;

    beforeEach(() => {
      mockedGetAuthToken.mockReset();
    });

    it("should exchange code for access token", async () => {
      // Arrange
      const todoistTokenResponse: AuthTokenResponse = {
        accessToken: TEST_ACCESS_TOKEN,
        tokenType: "Bearer",
      };
      const code = "test-auth-code";
      mockedGetAuthToken.mockResolvedValue(todoistTokenResponse);

      // Act
      const accessToken
        = await todoistApiClientMock.exchangeOAuthCodeForAccessToken(code);

      // Assert
      expect(accessToken).toEqual(todoistTokenResponse.accessToken);
    });

    it("should throw if token exchange fails", async () => {
      // Arrange
      const error = new TodoistRequestError("Token exchange failed");
      const code = "test-auth-code";
      mockedGetAuthToken.mockRejectedValue(error);

      // Act & Assert
      await expect(
        todoistApiClientMock.exchangeOAuthCodeForAccessToken(code),
      ).rejects.toThrow(error);
    });
  });

  describe("registerUserAccessToken", () => {
    it("should create a new session if one doesn't exist", async () => {
      // Arrange
      mockSessionManager.getSession = jest.fn().mockResolvedValue(undefined);
      mockSessionManager.createSession = jest.fn().mockResolvedValue(undefined);

      // Act
      await todoistApiClientMock.registerUserAccessToken(
        TEST_USER_ID,
        TEST_ACCESS_TOKEN,
      );

      // Assert
      expect(mockSessionManager.getSession).toHaveBeenCalledWith(TEST_USER_ID);
      expect(mockSessionManager.createSession).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: TEST_USER_ID,
          status: UserSessionStatus.Completed,
          oauthState: null,
          accessToken: TEST_ACCESS_TOKEN,
        }),
      );
    });

    it("should update existing session if one exists", async () => {
      // Arrange
      const existingSession = {
        userId: TEST_USER_ID,
        accessToken: "old-access-token",
      };
      mockSessionManager.getSession = jest.fn().mockResolvedValue(
        existingSession,
      );
      mockSessionManager.updateSession = jest.fn().mockResolvedValue(undefined);

      // Act
      await todoistApiClientMock.registerUserAccessToken(
        TEST_USER_ID,
        TEST_ACCESS_TOKEN,
      );

      // Assert
      expect(mockSessionManager.getSession).toHaveBeenCalledWith(TEST_USER_ID);
      expect(mockSessionManager.updateSession).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: TEST_USER_ID,
          status: UserSessionStatus.Completed,
          oauthState: null,
          accessToken: TEST_ACCESS_TOKEN,
        }),
      );
    });

    it("should throw if session persistence fails", async () => {
      // Arrange
      const error = new PersistenceError("Database error");
      mockSessionManager.getSession = jest.fn().mockResolvedValue(undefined);
      mockSessionManager.createSession = jest.fn().mockRejectedValue(error);

      // Act & Assert
      await expect(
        todoistApiClientMock.registerUserAccessToken(
          TEST_USER_ID,
          TEST_ACCESS_TOKEN,
        ),
      ).rejects.toThrow(error);
    });
  });

  describe("getUserApi", () => {
    it("should create a Todoist API client instance for the user", async () => {
      // Arrange
      mockSessionManager.getSession = jest.fn().mockResolvedValue({
        userId: TEST_USER_ID,
        accessToken: TEST_ACCESS_TOKEN,
      });
      mockSessionManager.touchSession = jest.fn().mockResolvedValue(undefined);

      // Act
      const apiInstance = await todoistApiClientMock.getUserApi(TEST_USER_ID);

      // Assert
      expect(mockSessionManager.getSession).toHaveBeenCalledWith(TEST_USER_ID);
      expect(apiInstance).toBeInstanceOf(TodoistApi);
      expect((apiInstance as any).authToken).toEqual(TEST_ACCESS_TOKEN);
    });

    it("should touch the session when a valid token is found", async () => {
      // Arrange
      mockSessionManager.getSession = jest.fn().mockResolvedValue({
        userId: TEST_USER_ID,
        accessToken: TEST_ACCESS_TOKEN,
      });
      mockSessionManager.touchSession = jest.fn().mockResolvedValue(undefined);

      // Act
      await todoistApiClientMock.getUserApi(TEST_USER_ID);

      // Assert
      expect(mockSessionManager.touchSession).toHaveBeenCalledWith(TEST_USER_ID);
    });

    it("should not touch the session when no session is found", async () => {
      // Arrange
      mockSessionManager.getSession = jest.fn().mockResolvedValue(undefined);
      mockSessionManager.touchSession = jest.fn();

      // Act & Assert
      await expect(
        todoistApiClientMock.getUserApi(TEST_USER_ID),
      ).rejects.toThrow(/No Todoist access token found for user/);
      expect(mockSessionManager.touchSession).not.toHaveBeenCalled();
    });

    it("should not touch the session when the session has no access token", async () => {
      // Arrange
      mockSessionManager.getSession = jest.fn().mockResolvedValue({
        userId: TEST_USER_ID,
        accessToken: "",
      });
      mockSessionManager.touchSession = jest.fn();

      // Act & Assert
      await expect(
        todoistApiClientMock.getUserApi(TEST_USER_ID),
      ).rejects.toThrow(/No Todoist access token found for user/);
      expect(mockSessionManager.touchSession).not.toHaveBeenCalled();
    });

    it("should still return the API instance when touchSession fails", async () => {
      // Arrange
      mockSessionManager.getSession = jest.fn().mockResolvedValue({
        userId: TEST_USER_ID,
        accessToken: TEST_ACCESS_TOKEN,
      });
      mockSessionManager.touchSession = jest.fn().mockRejectedValue(
        new Error("DB connection lost"),
      );

      // Act
      const apiInstance = await todoistApiClientMock.getUserApi(TEST_USER_ID);

      // Assert
      expect(apiInstance).toBeInstanceOf(TodoistApi);
    });

    it("should throw if no session is found for the user", async () => {
      // Arrange
      mockSessionManager.getSession = jest.fn().mockResolvedValue(undefined);

      // Act & Assert
      await expect(
        todoistApiClientMock.getUserApi(TEST_USER_ID),
      ).rejects.toThrow(/No Todoist access token found for user/);
    });

    it("should throw if user session has no access token", async () => {
      // Arrange
      mockSessionManager.getSession = jest.fn().mockResolvedValue({
        userId: TEST_USER_ID,
        accessToken: "",
      });

      // Act & Assert
      await expect(
        todoistApiClientMock.getUserApi(TEST_USER_ID),
      ).rejects.toThrow(/No Todoist access token found for user/);
    });
  });

  describe("getUserApi — Redis caching", () => {
    it("should return cached token from Redis on cache hit without calling sessionManager.getSession", async () => {
      // Arrange
      mockRedisService.get.mockResolvedValue(TEST_ACCESS_TOKEN);

      // Act
      const apiInstance = await todoistClientWithRedis.getUserApi(TEST_USER_ID);

      // Assert
      expect(mockRedisService.get).toHaveBeenCalledWith(
        `tickly:access_token:${TEST_USER_ID}`,
      );
      expect(mockSessionManager.getSession).not.toHaveBeenCalled();
      expect(apiInstance).toBeInstanceOf(TodoistApi);
    });

    it("should still touch the session on a Redis cache hit", async () => {
      // Arrange
      mockRedisService.get.mockResolvedValue(TEST_ACCESS_TOKEN);

      // Act
      await todoistClientWithRedis.getUserApi(TEST_USER_ID);

      // Assert
      expect(mockSessionManager.touchSession).toHaveBeenCalledWith(TEST_USER_ID);
    });

    it("should fetch token from DB and store it in Redis on cache miss", async () => {
      // Arrange
      mockRedisService.get.mockResolvedValue(null);
      mockSessionManager.getSession = jest.fn().mockResolvedValue({
        userId: TEST_USER_ID,
        accessToken: TEST_ACCESS_TOKEN,
      });

      // Act
      await todoistClientWithRedis.getUserApi(TEST_USER_ID);

      // Assert
      expect(mockRedisService.set).toHaveBeenCalledWith(
        `tickly:access_token:${TEST_USER_ID}`,
        TEST_ACCESS_TOKEN,
        1200,
      );
    });

    it("should fall back to DB when Redis is unavailable", async () => {
      // Arrange
      mockRedisService.isAvailable.mockReturnValue(false);
      mockSessionManager.getSession = jest.fn().mockResolvedValue({
        userId: TEST_USER_ID,
        accessToken: TEST_ACCESS_TOKEN,
      });

      // Act
      const apiInstance = await todoistClientWithRedis.getUserApi(TEST_USER_ID);

      // Assert
      expect(mockRedisService.get).not.toHaveBeenCalled();
      expect(mockSessionManager.getSession).toHaveBeenCalledWith(TEST_USER_ID);
      expect(apiInstance).toBeInstanceOf(TodoistApi);
    });

    it("should work correctly when no redisService is provided", async () => {
      // Arrange
      mockSessionManager.getSession = jest.fn().mockResolvedValue({
        userId: TEST_USER_ID,
        accessToken: TEST_ACCESS_TOKEN,
      });

      // Act
      const apiInstance = await todoistApiClientMock.getUserApi(TEST_USER_ID);

      // Assert
      expect(mockSessionManager.getSession).toHaveBeenCalledWith(TEST_USER_ID);
      expect(apiInstance).toBeInstanceOf(TodoistApi);
    });
  });

  describe("addTask", () => {
    it("should add a task for the user", async () => {
      // Arrange
      const taskArgs = {
        content: "Test task",
      };
      const createdTask = {
        id: "test-task-id",
        content: taskArgs.content,
      };
      const addTaskMock = jest.fn().mockResolvedValue(createdTask);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({
        addTask: addTaskMock,
      });
      mockSessionManager.getSession = jest.fn().mockResolvedValue({
        userId: TEST_USER_ID,
        accessToken: TEST_ACCESS_TOKEN,
      });

      // Act
      const result
        = await todoistApiClientMock.addTask(TEST_USER_ID, taskArgs);

      // Assert
      expect(addTaskMock).toHaveBeenCalledWith(taskArgs);
      expect(result).toEqual(createdTask);
    });

    it("should use the provided api instance instead of fetching one", async () => {
      // Arrange
      const taskArgs = {
        content: "Test task",
      };
      const createdTask = {
        id: "test-task-id",
        content: taskArgs.content,
      };
      const addTaskMock = jest.fn().mockResolvedValue(createdTask);
      const providedApi = {
        addTask: addTaskMock,
      } as unknown as import("@doist/todoist-api-typescript").TodoistApi;
      const getUserApiSpy = jest.spyOn(todoistApiClientMock, "getUserApi");

      // Act
      const result
        = await todoistApiClientMock.addTask(TEST_USER_ID, taskArgs, providedApi);

      // Assert
      expect(addTaskMock).toHaveBeenCalledWith(taskArgs);
      expect(result).toEqual(createdTask);
      expect(getUserApiSpy).not.toHaveBeenCalled();
    });

    it("should throw TaskNotFoundError when the parent task is not found (404)", async () => {
      // Arrange
      const taskArgs = { content: "Sub-task", parentId: "parent-999" };
      const error = new TodoistRequestError("Not found", 404);
      const addTaskMock = jest.fn().mockRejectedValue(error);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({ addTask: addTaskMock });

      // Act & Assert
      await expect(todoistApiClientMock.addTask(TEST_USER_ID, taskArgs))
        .rejects
        .toThrow(TaskNotFoundError);
    });

    it("should throw OAuthError and invalidate the Redis cache when the API returns 401", async () => {
      // Arrange
      const taskArgs = { content: "Sub-task", parentId: "parent-999" };
      const error = new TodoistRequestError("Unauthorized", 401);
      const addTaskMock = jest.fn().mockRejectedValue(error);
      todoistClientWithRedis.getUserApi = jest.fn().mockResolvedValue({ addTask: addTaskMock });

      // Act & Assert
      await expect(todoistClientWithRedis.addTask(TEST_USER_ID, taskArgs))
        .rejects
        .toThrow(OAuthError);
      expect(mockRedisService.delete)
        .toHaveBeenCalledWith(`tickly:access_token:${TEST_USER_ID}`);
    });
  });

  describe("quickAddTask", () => {
    it("should add a task for the user", async () => {
      // Arrange
      const taskArgs = {
        text: "Test task",
      };
      const createdTask = {
        id: "test-task-id",
        content: taskArgs.text,
      };
      const addTaskMock = jest.fn().mockResolvedValue(createdTask);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({
        quickAddTask: addTaskMock,
      });
      mockSessionManager.getSession = jest.fn().mockResolvedValue({
        userId: TEST_USER_ID,
        accessToken: TEST_ACCESS_TOKEN,
      });

      // Act
      const result
        = await todoistApiClientMock.quickAddTask(TEST_USER_ID, taskArgs);

      // Assert
      expect(addTaskMock).toHaveBeenCalledWith(taskArgs);
      expect(result).toEqual(createdTask);
    });

    it("should use the provided api instance instead of fetching one", async () => {
      // Arrange
      const taskArgs = {
        text: "Test task",
      };
      const createdTask = {
        id: "test-task-id",
        content: taskArgs.text,
      };
      const addTaskMock = jest.fn().mockResolvedValue(createdTask);
      const providedApi = {
        quickAddTask: addTaskMock,
      } as unknown as import("@doist/todoist-api-typescript").TodoistApi;
      const getUserApiSpy = jest.spyOn(todoistApiClientMock, "getUserApi");

      // Act
      const result
        = await todoistApiClientMock.quickAddTask(TEST_USER_ID, taskArgs, providedApi);

      // Assert
      expect(addTaskMock).toHaveBeenCalledWith(taskArgs);
      expect(result).toEqual(createdTask);
      expect(getUserApiSpy).not.toHaveBeenCalled();
    });
  });

  describe("addTaskBySelectedDate", () => {
    it("should add a task with today's date when Today is selected", async () => {
      // Arrange
      const taskArgs = { content: "Test task" };
      const createdTask = { id: "test-task-id", content: taskArgs.content };
      const addTaskMock = jest.fn().mockResolvedValue(createdTask);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({
        addTask: addTaskMock,
      });
      mockSessionManager.getSession = jest.fn().mockResolvedValue({
        userId: TEST_USER_ID,
        accessToken: TEST_ACCESS_TOKEN,
      });
      const expectedDate = new Date().toISOString().slice(0, 10);

      // Act
      const result = await todoistApiClientMock.addTaskBySelectedDate(
        TEST_USER_ID,
        DueStringSelectionOptions.Today,
        taskArgs,
      );

      // Assert
      expect(addTaskMock).toHaveBeenCalledWith({
        ...taskArgs,
        dueDate: expectedDate,
      });
      expect(result).toEqual(createdTask);
    });

    it("should add a task with tomorrow's date when Tomorrow is selected", async () => {
      // Arrange
      const taskArgs = { content: "Test task" };
      const createdTask = { id: "test-task-id", content: taskArgs.content };
      const addTaskMock = jest.fn().mockResolvedValue(createdTask);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({
        addTask: addTaskMock,
      });
      mockSessionManager.getSession = jest.fn().mockResolvedValue({
        userId: TEST_USER_ID,
        accessToken: TEST_ACCESS_TOKEN,
      });
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const expectedDate = tomorrow.toISOString().slice(0, 10);

      // Act
      const result = await todoistApiClientMock.addTaskBySelectedDate(
        TEST_USER_ID,
        DueStringSelectionOptions.Tomorrow,
        taskArgs,
      );

      // Assert
      expect(addTaskMock).toHaveBeenCalledWith({
        ...taskArgs,
        dueDate: expectedDate,
      });
      expect(result).toEqual(createdTask);
    });

    it("should add a task with next Monday's date when NextMonday is selected", async () => {
      // Arrange
      const taskArgs = { content: "Test task" };
      const createdTask = { id: "test-task-id", content: taskArgs.content };
      const addTaskMock = jest.fn().mockResolvedValue(createdTask);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({
        addTask: addTaskMock,
      });
      mockSessionManager.getSession = jest.fn().mockResolvedValue({
        userId: TEST_USER_ID,
        accessToken: TEST_ACCESS_TOKEN,
      });

      const today = new Date();
      const dayOfWeek = today.getDay();
      const daysUntilNextMonday = (8 - dayOfWeek) % 7 || 7;
      const nextMonday = new Date(today);
      nextMonday.setDate(today.getDate() + daysUntilNextMonday);
      const expectedDate = nextMonday.toISOString().slice(0, 10);

      // Act
      const result = await todoistApiClientMock.addTaskBySelectedDate(
        TEST_USER_ID,
        DueStringSelectionOptions.NextMonday,
        taskArgs,
      );

      // Assert
      expect(addTaskMock).toHaveBeenCalledWith({
        ...taskArgs,
        dueDate: expectedDate,
      });
      expect(result).toEqual(createdTask);
    });

    it("should add a task with next week's date when NextWeek is selected", async () => {
      // Arrange
      const taskArgs = { content: "Test task" };
      const createdTask = { id: "test-task-id", content: taskArgs.content };
      const addTaskMock = jest.fn().mockResolvedValue(createdTask);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({
        addTask: addTaskMock,
      });
      mockSessionManager.getSession = jest.fn().mockResolvedValue({
        userId: TEST_USER_ID,
        accessToken: TEST_ACCESS_TOKEN,
      });
      const nextWeek = new Date();
      nextWeek.setDate(nextWeek.getDate() + 7);
      const expectedDate = nextWeek.toISOString().slice(0, 10);

      // Act
      const result = await todoistApiClientMock.addTaskBySelectedDate(
        TEST_USER_ID,
        DueStringSelectionOptions.NextWeek,
        taskArgs,
      );

      // Assert
      expect(addTaskMock).toHaveBeenCalledWith({
        ...taskArgs,
        dueDate: expectedDate,
      });
      expect(result).toEqual(createdTask);
    });

    it("should add a task with next month's date when NextMonth is selected", async () => {
      // Arrange
      const taskArgs = { content: "Test task" };
      const createdTask = { id: "test-task-id", content: taskArgs.content };
      const addTaskMock = jest.fn().mockResolvedValue(createdTask);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({
        addTask: addTaskMock,
      });
      mockSessionManager.getSession = jest.fn().mockResolvedValue({
        userId: TEST_USER_ID,
        accessToken: TEST_ACCESS_TOKEN,
      });
      const nextMonth = new Date();
      nextMonth.setMonth(nextMonth.getMonth() + 1);
      const expectedDate = nextMonth.toISOString().slice(0, 10);

      // Act
      const result = await todoistApiClientMock.addTaskBySelectedDate(
        TEST_USER_ID,
        DueStringSelectionOptions.NextMonth,
        taskArgs,
      );

      // Assert
      expect(addTaskMock).toHaveBeenCalledWith({
        ...taskArgs,
        dueDate: expectedDate,
      });
      expect(result).toEqual(createdTask);
    });

    it("should add a task with no due date when None is selected", async () => {
      // Arrange
      const taskArgs = { content: "Test task" };
      const createdTask = { id: "test-task-id", content: taskArgs.content };
      const addTaskMock = jest.fn().mockResolvedValue(createdTask);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({
        addTask: addTaskMock,
      });
      mockSessionManager.getSession = jest.fn().mockResolvedValue({
        userId: TEST_USER_ID,
        accessToken: TEST_ACCESS_TOKEN,
      });

      // Act
      const result = await todoistApiClientMock.addTaskBySelectedDate(
        TEST_USER_ID,
        undefined,
        taskArgs,
      );

      // Assert
      expect(addTaskMock).toHaveBeenCalledWith({
        ...taskArgs,
        dueDate: undefined,
      });
      expect(result).toEqual(createdTask);
    });

    it("should use the provided api instance instead of fetching one", async () => {
      // Arrange
      const taskArgs = { content: "Test task" };
      const createdTask = { id: "test-task-id", content: taskArgs.content };
      const addTaskMock = jest.fn().mockResolvedValue(createdTask);
      const providedApi = {
        addTask: addTaskMock,
      } as unknown as import("@doist/todoist-api-typescript").TodoistApi;
      const getUserApiSpy = jest.spyOn(todoistApiClientMock, "getUserApi");

      // Act
      const result = await todoistApiClientMock.addTaskBySelectedDate(
        TEST_USER_ID,
        DueStringSelectionOptions.Today,
        taskArgs,
        providedApi,
      );

      // Assert
      expect(result).toEqual(createdTask);
      expect(getUserApiSpy).not.toHaveBeenCalled();
    });
  });

  describe("getActiveTasks", () => {
    it("should return all tasks when the response has a single page", async () => {
      // Arrange
      const tasks = [{ id: "1", content: "Task A" }, { id: "2", content: "Task B" }];
      const getTasksMock = jest.fn().mockResolvedValue({ results: tasks, nextCursor: null });
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({ getTasks: getTasksMock });

      // Act
      const result = await todoistApiClientMock.getActiveTasks(TEST_USER_ID);

      // Assert
      expect(getTasksMock).toHaveBeenCalledTimes(1);
      expect(getTasksMock).toHaveBeenCalledWith({ cursor: null, limit: 200 });
      expect(result).toEqual(tasks);
    });

    it("should accumulate results across multiple pages using cursor pagination", async () => {
      // Arrange
      const page1 = [{ id: "1", content: "Task A" }];
      const page2 = [{ id: "2", content: "Task B" }];
      const getTasksMock = jest.fn()
        .mockResolvedValueOnce({ results: page1, nextCursor: "cursor-abc" })
        .mockResolvedValueOnce({ results: page2, nextCursor: null });
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({ getTasks: getTasksMock });

      // Act
      const result = await todoistApiClientMock.getActiveTasks(TEST_USER_ID);

      // Assert
      expect(getTasksMock).toHaveBeenCalledTimes(2);
      expect(getTasksMock).toHaveBeenNthCalledWith(1, { cursor: null, limit: 200 });
      expect(getTasksMock).toHaveBeenNthCalledWith(2, { cursor: "cursor-abc", limit: 200 });
      expect(result).toEqual([...page1, ...page2]);
    });

    it("should return an empty array when there are no tasks", async () => {
      // Arrange
      const getTasksMock = jest.fn().mockResolvedValue({ results: [], nextCursor: null });
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({ getTasks: getTasksMock });

      // Act
      const result = await todoistApiClientMock.getActiveTasks(TEST_USER_ID);

      // Assert
      expect(result).toEqual([]);
    });

    it("should use the provided api instance instead of fetching one", async () => {
      // Arrange
      const getTasksMock = jest.fn().mockResolvedValue({ results: [], nextCursor: null });
      const providedApi = {
        getTasks: getTasksMock,
      } as unknown as import("@doist/todoist-api-typescript").TodoistApi;
      const getUserApiSpy = jest.spyOn(todoistApiClientMock, "getUserApi");

      // Act
      await todoistApiClientMock.getActiveTasks(TEST_USER_ID, providedApi);

      // Assert
      expect(getUserApiSpy).not.toHaveBeenCalled();
      expect(getTasksMock).toHaveBeenCalled();
    });

    it("should throw if the API call fails", async () => {
      // Arrange
      const error = new Error("Network error");
      const getTasksMock = jest.fn().mockRejectedValue(error);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({ getTasks: getTasksMock });

      // Act & Assert
      await expect(todoistApiClientMock.getActiveTasks(TEST_USER_ID)).rejects.toThrow(error);
    });
  });

  describe("closeTask", () => {
    it("should close a task for the user", async () => {
      // Arrange
      const taskId = "task-123";
      const closeTaskMock = jest.fn().mockResolvedValue(undefined);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({
        closeTask: closeTaskMock,
      });

      // Act
      await todoistApiClientMock.closeTask(TEST_USER_ID, taskId);

      // Assert
      expect(todoistApiClientMock.getUserApi).toHaveBeenCalledWith(TEST_USER_ID);
      expect(closeTaskMock).toHaveBeenCalledWith(taskId);
    });

    it("should throw if getUserApi fails", async () => {
      // Arrange
      const taskId = "task-123";
      const error = new Error("No session");
      todoistApiClientMock.getUserApi = jest.fn().mockRejectedValue(error);

      // Act & Assert
      await expect(todoistApiClientMock.closeTask(TEST_USER_ID, taskId))
        .rejects
        .toThrow(error);
    });

    it("should throw if the API call fails", async () => {
      // Arrange
      const taskId = "task-123";
      const error = new Error("API error");
      const closeTaskMock = jest.fn().mockRejectedValue(error);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({
        closeTask: closeTaskMock,
      });

      // Act & Assert
      await expect(todoistApiClientMock.closeTask(TEST_USER_ID, taskId))
        .rejects
        .toThrow(error);
    });

    it("should throw TaskNotFoundError when the task is not found (404)", async () => {
      // Arrange
      const taskId = "task-123";
      const error = new TodoistRequestError("Not found", 404);
      const closeTaskMock = jest.fn().mockRejectedValue(error);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({
        closeTask: closeTaskMock,
      });

      // Act & Assert
      await expect(todoistApiClientMock.closeTask(TEST_USER_ID, taskId))
        .rejects
        .toThrow(TaskNotFoundError);
    });

    it("should throw OAuthError and invalidate the Redis cache when the API returns 401", async () => {
      // Arrange
      const taskId = "task-123";
      const error = new TodoistRequestError("Unauthorized", 401);
      const closeTaskMock = jest.fn().mockRejectedValue(error);
      todoistClientWithRedis.getUserApi = jest.fn().mockResolvedValue({
        closeTask: closeTaskMock,
      });

      // Act & Assert
      await expect(todoistClientWithRedis.closeTask(TEST_USER_ID, taskId))
        .rejects
        .toThrow(OAuthError);
      expect(mockRedisService.delete)
        .toHaveBeenCalledWith(`tickly:access_token:${TEST_USER_ID}`);
    });

  });

  describe("deleteTask", () => {
    it("should delete a task for the user", async () => {
      // Arrange
      const taskId = "task-456";
      const deleteTaskMock = jest.fn().mockResolvedValue(undefined);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({
        deleteTask: deleteTaskMock,
      });

      // Act
      await todoistApiClientMock.deleteTask(TEST_USER_ID, taskId);

      // Assert
      expect(todoistApiClientMock.getUserApi).toHaveBeenCalledWith(TEST_USER_ID);
      expect(deleteTaskMock).toHaveBeenCalledWith(taskId);
    });

    it("should throw if getUserApi fails", async () => {
      // Arrange
      const taskId = "task-456";
      const error = new Error("No session");
      todoistApiClientMock.getUserApi = jest.fn().mockRejectedValue(error);

      // Act & Assert
      await expect(todoistApiClientMock.deleteTask(TEST_USER_ID, taskId))
        .rejects
        .toThrow(error);
    });

    it("should throw if the API call fails", async () => {
      // Arrange
      const taskId = "task-456";
      const error = new Error("API error");
      const deleteTaskMock = jest.fn().mockRejectedValue(error);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({
        deleteTask: deleteTaskMock,
      });

      // Act & Assert
      await expect(todoistApiClientMock.deleteTask(TEST_USER_ID, taskId))
        .rejects
        .toThrow(error);
    });

    it("should throw TaskNotFoundError when the task is not found (404)", async () => {
      // Arrange
      const taskId = "task-456";
      const error = new TodoistRequestError("Not found", 404);
      const deleteTaskMock = jest.fn().mockRejectedValue(error);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({
        deleteTask: deleteTaskMock,
      });

      // Act & Assert
      await expect(todoistApiClientMock.deleteTask(TEST_USER_ID, taskId))
        .rejects
        .toThrow(TaskNotFoundError);
    });

    it("should throw OAuthError and invalidate the Redis cache when the API returns 401", async () => {
      // Arrange
      const taskId = "task-456";
      const error = new TodoistRequestError("Unauthorized", 401);
      const deleteTaskMock = jest.fn().mockRejectedValue(error);
      todoistClientWithRedis.getUserApi = jest.fn().mockResolvedValue({
        deleteTask: deleteTaskMock,
      });

      // Act & Assert
      await expect(todoistClientWithRedis.deleteTask(TEST_USER_ID, taskId))
        .rejects
        .toThrow(OAuthError);
      expect(mockRedisService.delete)
        .toHaveBeenCalledWith(`tickly:access_token:${TEST_USER_ID}`);
    });

  });

  describe("getTask", () => {
    it("should return a task for the user", async () => {
      // Arrange
      const taskId = "task-789";
      const mockTask = { id: taskId, content: "Test task" };
      const getTaskMock = jest.fn().mockResolvedValue(mockTask);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({
        getTask: getTaskMock,
      });

      // Act
      const result = await todoistApiClientMock.getTask(TEST_USER_ID, taskId);

      // Assert
      expect(todoistApiClientMock.getUserApi).toHaveBeenCalledWith(TEST_USER_ID);
      expect(getTaskMock).toHaveBeenCalledWith(taskId);
      expect(result).toEqual(mockTask);
    });

    it("should use the provided api instance instead of fetching one", async () => {
      // Arrange
      const taskId = "task-789";
      const mockTask = { id: taskId, content: "Test task" };
      const getTaskMock = jest.fn().mockResolvedValue(mockTask);
      const providedApi = {
        getTask: getTaskMock,
      } as unknown as import("@doist/todoist-api-typescript").TodoistApi;
      const getUserApiSpy = jest.spyOn(todoistApiClientMock, "getUserApi");

      // Act
      const result
        = await todoistApiClientMock.getTask(TEST_USER_ID, taskId, providedApi);

      // Assert
      expect(getTaskMock).toHaveBeenCalledWith(taskId);
      expect(result).toEqual(mockTask);
      expect(getUserApiSpy).not.toHaveBeenCalled();
    });

    it("should throw OAuthError when no session exists", async () => {
      // Arrange
      const taskId = "task-789";
      mockSessionManager.getSession = jest.fn().mockResolvedValue(undefined);

      // Act & Assert
      await expect(todoistApiClientMock.getTask(TEST_USER_ID, taskId))
        .rejects
        .toThrow(/No Todoist access token found for user/);
    });

    it("should throw TaskNotFoundError when the task is not found (404)", async () => {
      // Arrange
      const taskId = "task-789";
      const error = new TodoistRequestError("Not found", 404);
      const getTaskMock = jest.fn().mockRejectedValue(error);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({
        getTask: getTaskMock,
      });

      // Act & Assert
      await expect(todoistApiClientMock.getTask(TEST_USER_ID, taskId))
        .rejects
        .toThrow(TaskNotFoundError);
    });

    it("should throw OAuthError and invalidate the Redis cache when the API returns 401", async () => {
      // Arrange
      const taskId = "task-789";
      const error = new TodoistRequestError("Unauthorized", 401);
      const getTaskMock = jest.fn().mockRejectedValue(error);
      todoistClientWithRedis.getUserApi = jest.fn().mockResolvedValue({
        getTask: getTaskMock,
      });

      // Act & Assert
      await expect(todoistClientWithRedis.getTask(TEST_USER_ID, taskId))
        .rejects
        .toThrow(OAuthError);
      expect(mockRedisService.delete)
        .toHaveBeenCalledWith(`tickly:access_token:${TEST_USER_ID}`);
    });
  });

  describe("updateTask", () => {
    it("should update a task for the user", async () => {
      // Arrange
      const taskId = "task-999";
      const updateArgs = { content: "Updated task", priority: 2 };
      const updatedTask = { id: taskId, content: "Updated task", priority: 2 };
      const updateTaskMock = jest.fn().mockResolvedValue(updatedTask);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({
        updateTask: updateTaskMock,
      });

      // Act
      const result
        = await todoistApiClientMock.updateTask(TEST_USER_ID, taskId, updateArgs);

      // Assert
      expect(todoistApiClientMock.getUserApi).toHaveBeenCalledWith(TEST_USER_ID);
      expect(updateTaskMock).toHaveBeenCalledWith(taskId, updateArgs);
      expect(result).toEqual(updatedTask);
    });

    it("should use the provided api instance instead of fetching one", async () => {
      // Arrange
      const taskId = "task-999";
      const updateArgs = { content: "Updated task" };
      const updatedTask = { id: taskId, content: "Updated task" };
      const updateTaskMock = jest.fn().mockResolvedValue(updatedTask);
      const providedApi = {
        updateTask: updateTaskMock,
      } as unknown as import("@doist/todoist-api-typescript").TodoistApi;
      const getUserApiSpy = jest.spyOn(todoistApiClientMock, "getUserApi");

      // Act
      const result = await todoistApiClientMock.updateTask(
        TEST_USER_ID,
        taskId,
        updateArgs,
        providedApi,
      );

      // Assert
      expect(updateTaskMock).toHaveBeenCalledWith(taskId, updateArgs);
      expect(result).toEqual(updatedTask);
      expect(getUserApiSpy).not.toHaveBeenCalled();
    });

    it("should throw OAuthError when no session exists", async () => {
      // Arrange
      const taskId = "task-999";
      const updateArgs = { content: "Updated task" };
      mockSessionManager.getSession = jest.fn().mockResolvedValue(undefined);

      // Act & Assert
      await expect(todoistApiClientMock.updateTask(TEST_USER_ID, taskId, updateArgs))
        .rejects
        .toThrow(/No Todoist access token found for user/);
    });

    it("should throw TaskNotFoundError when the task is not found (404)", async () => {
      // Arrange
      const taskId = "task-999";
      const updateArgs = { content: "Updated task" };
      const error = new TodoistRequestError("Not found", 404);
      const updateTaskMock = jest.fn().mockRejectedValue(error);
      todoistApiClientMock.getUserApi = jest.fn().mockResolvedValue({
        updateTask: updateTaskMock,
      });

      // Act & Assert
      await expect(todoistApiClientMock.updateTask(TEST_USER_ID, taskId, updateArgs))
        .rejects
        .toThrow(TaskNotFoundError);
    });

    it("should throw OAuthError and invalidate the Redis cache when the API returns 401", async () => {
      // Arrange
      const taskId = "task-999";
      const updateArgs = { content: "Updated task" };
      const error = new TodoistRequestError("Unauthorized", 401);
      const updateTaskMock = jest.fn().mockRejectedValue(error);
      todoistClientWithRedis.getUserApi = jest.fn().mockResolvedValue({
        updateTask: updateTaskMock,
      });

      // Act & Assert
      await expect(todoistClientWithRedis.updateTask(TEST_USER_ID, taskId, updateArgs))
        .rejects
        .toThrow(OAuthError);
      expect(mockRedisService.delete)
        .toHaveBeenCalledWith(`tickly:access_token:${TEST_USER_ID}`);
    });
  });
});

describe("getTaskDueDate", () => {
  it("should return null when the task has no due date", () => {
    // Act
    const result = TodoistApiClient.getTaskDueDate({ due: null } as unknown as Task);

    // Assert
    expect(result).toBeNull();
  });

  it("should return a local Date at midnight for a plain date string", () => {
    // Arrange
    const task = { due: { date: "2024-11-15" } } as unknown as Task;

    // Act
    const result = TodoistApiClient.getTaskDueDate(task)!;

    // Assert
    expect(result.getFullYear()).toBe(2024);
    expect(result.getMonth()).toBe(10); // 0-indexed November
    expect(result.getDate()).toBe(15);
    expect(result.getHours()).toBe(0);
    expect(result.getMinutes()).toBe(0);
  });

  it("should normalize a datetime string to just the date portion", () => {
    // Arrange
    const task = { due: { date: "2024-11-15T09:00:00+01:00" } } as unknown as Task;

    // Act
    const result = TodoistApiClient.getTaskDueDate(task)!;

    // Assert
    expect(result.getFullYear()).toBe(2024);
    expect(result.getDate()).toBe(15);
    expect(result.getHours()).toBe(0);
  });
});

describe("getTaskTimestamp", () => {
  it("should return MAX_SAFE_INTEGER when the task has no due date", () => {
    // Act
    const result = TodoistApiClient.getTaskTimestamp({ due: null } as unknown as Task);

    // Assert
    expect(result).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("should return the Unix timestamp for a datetime task", () => {
    // Arrange
    const src = "2024-11-15T09:00:00Z";
    const task = { due: { datetime: src, date: "2024-11-15" } } as unknown as Task;

    // Act
    const result = TodoistApiClient.getTaskTimestamp(task);

    // Assert
    expect(result).toBe(new Date(src).getTime());
  });

  it("should shift a date-only task to 23:59:59 when endOfDayForDateOnly is true", () => {
    // Arrange
    const task = { due: { date: "2024-11-15", datetime: null } } as unknown as Task;
    const midnight = new Date("2024-11-15").getTime();

    // Act
    const result = TodoistApiClient.getTaskTimestamp(task, true);

    // Assert
    expect(result).toBe(midnight + 86399000);
  });

  it("should use midnight for a date-only task when endOfDayForDateOnly is false", () => {
    // Arrange
    const task = { due: { date: "2024-11-15", datetime: null } } as unknown as Task;

    // Act
    const result = TodoistApiClient.getTaskTimestamp(task, false);

    // Assert
    expect(result).toBe(new Date("2024-11-15").getTime());
  });
});
