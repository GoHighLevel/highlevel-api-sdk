import { SessionStorage } from './session-storage';
import { ISessionData } from './interfaces';
import { Logger, SDKLogger } from '../logging';

export interface MemorySessionStorageOptions {
  /**
   * Maximum number of sessions to keep. When exceeded, the least recently used
   * session is evicted. Unlimited when omitted.
   */
  maxEntries?: number;
}

type StoredSession = ISessionData & { createdAt: Date; updatedAt: Date };

/**
 * In-memory implementation of SessionStorage
 * Provides fast, non-persistent storage for sessions, tokens, and related data
 * Data is lost when the application restarts
 */
export class MemorySessionStorage extends SessionStorage {
  // Map preserves insertion order; entries are re-inserted on access so the first key is the least recently used
  private sessions: Map<string, StoredSession> = new Map();
  private clientId: string = '';
  private isInitialized: boolean = false;
  private maxEntries?: number;

  constructor(logger?: SDKLogger, options: MemorySessionStorageOptions = {}) {
    super(logger ? (logger.child?.('Memory') ?? logger) : new Logger('warn', 'GHL SDK Memory'));
    if (options.maxEntries !== undefined && (!Number.isInteger(options.maxEntries) || options.maxEntries < 1)) {
      throw new Error('maxEntries must be a positive integer');
    }
    this.maxEntries = options.maxEntries;
  }

  /**
   * Set the client ID (called automatically by HighLevel class)
   * @param clientId - The client ID from HighLevel configuration
   */
  setClientId(clientId: string): void {
    if (!clientId) {
      throw new Error('ClientId is required for session storage');
    }
    this.clientId = clientId;
    this.logger.debug(`MemorySessionStorage clientId set: ${this.getApplicationId()}`);
  }

  /**
   * Extract applicationId from clientId (first part before "-")
   * @returns Application ID extracted from clientId
   */
  private getApplicationId(): string {
    if (!this.clientId) {
      throw new Error('ClientId not set. Make sure HighLevel class has a valid clientId configured.');
    }
    return this.clientId.split('-')[0];
  }

  /**
   * Generate a unique key combining applicationId and resourceId
   * @param resourceId - The resource identifier (companyId or locationId)
   * @returns Unique composite key
   */
  private generateUniqueKey(resourceId: string): string {
    const applicationId = this.getApplicationId();
    return `${applicationId}:${resourceId}`;
  }

  /**
   * Look up a session and mark it as most recently used
   */
  private touch(uniqueKey: string): StoredSession | undefined {
    const sessionDocument = this.sessions.get(uniqueKey);
    if (sessionDocument) {
      this.sessions.delete(uniqueKey);
      this.sessions.set(uniqueKey, sessionDocument);
    }
    return sessionDocument;
  }

  /**
   * Drop least recently used sessions until the configured cap is respected
   */
  private evictIfNeeded(): void {
    if (this.maxEntries === undefined) return;
    while (this.sessions.size > this.maxEntries) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey === undefined) break;
      this.sessions.delete(oldestKey);
      this.logger.debug(`Evicted least recently used session: ${oldestKey}`);
    }
  }

  /**
   * Initialize the memory storage (no-op for memory storage)
   */
  async init(): Promise<void> {
    this.isInitialized = true;
    this.logger.info('MemorySessionStorage initialized');
  }

  /**
   * Close the memory storage (clears all data)
   */
  async disconnect(): Promise<void> {
    this.sessions.clear();
    this.isInitialized = false;
    this.logger.info('MemorySessionStorage disconnected and cleared');
  }

  /**
   * Create a collection (no-op for memory storage)
   * @param collectionName - Name of the collection (ignored in memory storage)
   */
  async createCollection(collectionName: string): Promise<void> {
    this.logger.debug(`MemorySessionStorage collection concept acknowledged: ${collectionName}`);
  }

  /**
   * Get a collection reference (returns collection name for memory storage)
   * @param collectionName - Name of the collection
   */
  async getCollection(collectionName: string): Promise<string> {
    return collectionName;
  }

  /**
   * Store a session in memory
   * @param resourceId - Unique identifier: it can be a companyId or a locationId
   * @param sessionData - Session data to store
   */
  async setSession(resourceId: string, sessionData: ISessionData): Promise<void> {
    try {
      const uniqueKey = this.generateUniqueKey(resourceId);
      
      const sessionDocument: StoredSession = {
        ...sessionData,
        expire_at: this.calculateExpireAt(sessionData.expires_in),
        createdAt: new Date(),
        updatedAt: new Date()
      };

      this.sessions.delete(uniqueKey);
      this.sessions.set(uniqueKey, sessionDocument);
      this.evictIfNeeded();

      this.logger.debug(`Session stored in memory: ${uniqueKey}`);
    } catch (error) {
      this.logger.error(`Error storing session ${this.getApplicationId()}:${resourceId}:`, error);
      throw error;
    }
  }

  /**
   * Retrieve a session from memory
   * @param resourceId - Unique identifier: it can be a companyId or a locationId
   * @returns Session data or null if not found
   */
  async getSession(resourceId: string): Promise<ISessionData | null> {
    try {
      const uniqueKey = this.generateUniqueKey(resourceId);
      
      const sessionDocument = this.touch(uniqueKey);
      
      if (!sessionDocument) {
        return null;
      }

      this.logger.debug(`Session retrieved from memory: ${uniqueKey}`);
      
      // Return the session data without the timestamps
      const { createdAt, updatedAt, ...sessionData } = sessionDocument;
      return sessionData as ISessionData;
    } catch (error) {
      this.logger.error(`Error retrieving session ${this.getApplicationId()}:${resourceId}:`, error);
      throw error;
    }
  }

  /**
   * Delete a session from memory
   * @param resourceId - Unique identifier: it can be a companyId or a locationId
   */
  async deleteSession(resourceId: string): Promise<void> {
    try {
      const uniqueKey = this.generateUniqueKey(resourceId);
      
      const deleted = this.sessions.delete(uniqueKey);
      
      if (deleted) {
        this.logger.debug(`Session deleted from memory: ${uniqueKey}`);
      } else {
        this.logger.debug(`Session not found for deletion: ${uniqueKey}`);
      }
    } catch (error) {
      this.logger.error(`Error deleting session ${this.getApplicationId()}:${resourceId}:`, error);
      throw error;
    }
  }

  /**
   * Get only the access token for a resource
   * @param resourceId - Unique identifier for the resource (companyId or locationId)
   * @returns Access token or null if not found
   */
  async getAccessToken(resourceId: string): Promise<string | null> {
    try {
      const uniqueKey = this.generateUniqueKey(resourceId);
      const sessionDocument = this.touch(uniqueKey);
      
      return sessionDocument?.access_token || null;
    } catch (error) {
      this.logger.error(`Error retrieving access token ${this.getApplicationId()}:${resourceId}:`, error);
      throw error;
    }
  }

  /**
   * Get only the refresh token for a resource
   * @param resourceId - Unique identifier for the resource (companyId or locationId)
   * @returns Refresh token or null if not found
   */
  async getRefreshToken(resourceId: string): Promise<string | null> {
    try {
      const uniqueKey = this.generateUniqueKey(resourceId);
      const sessionDocument = this.touch(uniqueKey);
      
      return sessionDocument?.refresh_token || null;
    } catch (error) {
      this.logger.error(`Error retrieving refresh token ${this.getApplicationId()}:${resourceId}:`, error);
      throw error;
    }
  }

  /**
   * Get all sessions for this application
   * @returns Array of session data for the application
   */
  async getSessionsByApplication(): Promise<ISessionData[]> {
    try {
      const applicationId = this.getApplicationId();
      const appSessions: ISessionData[] = [];
      
      for (const [key, sessionData] of this.sessions.entries()) {
        if (key.startsWith(`${applicationId}:`)) {
          const { createdAt, updatedAt, ...cleanSessionData } = sessionData;
          appSessions.push(cleanSessionData as ISessionData);
        }
      }
      
      this.logger.debug(`Found ${appSessions.length} sessions in memory for application: ${applicationId}`);
      return appSessions;
    } catch (error) {
      this.logger.error(`Error retrieving sessions for application ${this.getApplicationId()}:`, error);
      throw error;
    }
  }

  /**
   * Check if the storage is initialized
   * @returns Initialization status
   */
  public isStorageActive(): boolean {
    return this.isInitialized;
  }

  /**
   * Get current session count
   * @returns Number of sessions stored in memory
   */
  public getSessionCount(): number {
    return this.sessions.size;
  }

  /**
   * Get all session keys (for debugging)
   * @returns Array of all session keys
   */
  public getAllSessionKeys(): string[] {
    return Array.from(this.sessions.keys());
  }

  /**
   * Clear all sessions (useful for testing)
   */
  public clearAllSessions(): void {
    const count = this.sessions.size;
    this.sessions.clear();
    this.logger.debug(`Cleared ${count} sessions from memory`);
  }
}
