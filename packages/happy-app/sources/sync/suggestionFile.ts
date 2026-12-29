/**
 * Suggestion file search functionality using ripgrep for fast file discovery
 * Provides fuzzy search capabilities with in-memory caching for autocomplete suggestions
 */

import { searchFileList } from './fileListSearch';
import { sessionRipgrep } from './ops';
import { AsyncLock } from '@/utils/lock';

export interface FileItem {
    fileName: string;
    filePath: string;
    fullPath: string;
    fileType: 'file' | 'folder';
}

interface SearchOptions {
    limit?: number;
    /**
     * Search the list at hand, however old, instead of waiting for the device to send
     * a new one. If that finds nothing, this is called once a newer list is in.
     */
    onNewList?: () => void;
}

interface SessionCache {
    files: FileItem[];
    lastRefresh: number;
    refreshLock: AsyncLock;
}

class FileSearchCache {
    private sessions = new Map<string, SessionCache>();
    private cacheTimeout = 5 * 60 * 1000; // 5 minutes

    private getOrCreateSessionCache(sessionId: string): SessionCache {
        let cache = this.sessions.get(sessionId);
        if (!cache) {
            cache = {
                files: [],
                lastRefresh: 0,
                refreshLock: new AsyncLock()
            };
            this.sessions.set(sessionId, cache);
        }
        return cache;
    }

    private async ensureCacheValid(sessionId: string): Promise<void> {
        const cache = this.getOrCreateSessionCache(sessionId);
        const now = Date.now();
        
        // Check if cache needs refresh
        if (now - cache.lastRefresh <= this.cacheTimeout && cache.files.length > 0) {
            return; // Cache is still valid
        }

        // Use lock to prevent concurrent refreshes for this session
        await cache.refreshLock.inLock(async () => {
            // Double-check after acquiring lock: whoever was ahead in the queue has
            // usually refreshed it by now. An empty list only counts for a second.
            const age = Date.now() - cache.lastRefresh;
            if (age < (cache.files.length > 0 ? this.cacheTimeout : 1000)) {
                return;
            }

            console.log(`FileSearchCache: Refreshing file cache for session ${sessionId}...`);

            // Use ripgrep to get all files in the project. node_modules is left
            // out even where no .gitignore does it: it can hold most of a folder's
            // files, and a list that long gets cut short on the device, so the
            // project's own files go missing from it.
            const response = await sessionRipgrep(
                sessionId,
                ['--files', '--follow', '-g', '!node_modules'],
                undefined
            );

            if (!response.success || !response.stdout) {
                console.error('FileSearchCache: Failed to fetch files', response.error);
                console.log(response);
                return;
            }

            // Parse the output into file items.
            // Defensive: ripgrep_launcher.cjs in older CLI versions writes
            // info/warn messages ("Using packaged ripgrep binary",
            // "Falling back to ripgrep binary...", "⚠️  ripgrep not
            // available...") to stdout, so they get mixed into rg --files
            // output and end up rendered as ghost files. Drop any line that
            // matches a known launcher-noise prefix.
            const filePaths = response.stdout
                .split('\n')
                .map(p => p.trim())
                .filter(p => p.length > 0)
                .filter(p => !/^(Using |Falling |Install |⚠️|\s+•)/.test(p));

            // Clear existing files
            cache.files = [];

            // Add all files
            filePaths.forEach(path => {
                const nameStart = path.lastIndexOf('/') + 1;

                cache.files.push({
                    fileName: path.slice(nameStart) || path,
                    filePath: path.slice(0, nameStart),
                    fullPath: path,
                    fileType: 'file' as const
                });
            });

            // Add unique directories with trailing slash
            const directories = new Set<string>();
            filePaths.forEach(path => {
                // A folder seen before has its parents listed already
                if (directories.has(path.slice(0, path.lastIndexOf('/')))) return;
                for (let end = path.indexOf('/', 1); end !== -1; end = path.indexOf('/', end + 1)) {
                    directories.add(path.slice(0, end));
                }
            });

            directories.forEach(dirPath => {
                const parts = dirPath.split('/');
                const dirName = parts[parts.length - 1] + '/';  // Add trailing slash to directory name
                const parentPath = parts.slice(0, -1).join('/');

                cache.files.push({
                    fileName: dirName,
                    filePath: parentPath ? parentPath + '/' : '',
                    fullPath: dirPath + '/',  // Add trailing slash to full path
                    fileType: 'folder'
                });
            });

            cache.lastRefresh = Date.now();

            console.log(`FileSearchCache: Cached ${cache.files.length} files and directories for session ${sessionId}`);
        });
    }

    async search(sessionId: string, query: string, options: SearchOptions = {}): Promise<FileItem[]> {
        const { limit = 10, onNewList } = options;
        const cache = this.getOrCreateSessionCache(sessionId);
        const lastRefresh = cache.lastRefresh;
        const refresh = this.ensureCacheValid(sessionId);
        if (!onNewList) {
            await refresh;
        }

        // If query is empty, return most recently modified files
        const found = !query || query.trim().length === 0
            ? cache.files.slice(0, limit)
            : searchFileList(cache.files, query, limit);

        if (onNewList) {
            refresh.then(() => {
                // Files already on screen stay put: swapping them could move one from under a finger
                if (found.length === 0 && cache.files.length > 0 && cache.lastRefresh !== lastRefresh) {
                    onNewList();
                }
            }, () => { }); // the next search tries again
        }
        return found;
    }

    getAllFiles(sessionId: string): FileItem[] {
        const cache = this.sessions.get(sessionId);
        return cache ? [...cache.files] : [];
    }

    clearCache(sessionId?: string): void {
        if (sessionId) {
            this.sessions.delete(sessionId);
        } else {
            this.sessions.clear();
        }
    }
}

// Export singleton instance
export const fileSearchCache = new FileSearchCache();

// Main export: search files with fuzzy matching
export async function searchFiles(
    sessionId: string,
    query: string,
    options: SearchOptions = {}
): Promise<FileItem[]> {
    return fileSearchCache.search(sessionId, query, options);
}
/**
 * Fire-and-forget warm-up of a session's file cache so the first "@" query
 * doesn't block on the ripgrep round-trip to the machine.
 */
export function prefetchSessionFiles(sessionId: string): void {
    void fileSearchCache.search(sessionId, '', { limit: 1 }).catch(() => { });
}
