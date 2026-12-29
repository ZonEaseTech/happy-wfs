import { CommandSuggestion, CoworkerMentionSuggestion, FileMentionSuggestion, FriendMentionSuggestion } from '@/components/AgentInputSuggestionView';
import * as React from 'react';
import { searchFiles, FileItem } from '@/sync/suggestionFile';
import { searchCommands, searchDraftCommands, CommandItem, DraftCommandSource } from '@/sync/suggestionCommands';
import { getMentionableDisplayName, type MentionableUser } from '@/utils/chatFriendMentions';

export interface AgentInputSuggestion {
    key: string;
    text: string;
    component: React.ComponentType;
}

interface GetSuggestionsOptions {
    friends?: MentionableUser[];
    companyMembers?: MentionableUser[];
    includeFriends?: boolean;
    /** Called when no file matched but a newer file list has come in since: ask again. */
    onNewFiles?: () => void;
}

// The popup scrolls, so offer every match rather than the first few; the cap
// only guards against a pathological skill directory.
const COMMAND_SUGGESTION_LIMIT = 500;

export async function getCommandSuggestions(sessionId: string, query: string, kind?: 'command' | 'skill'): Promise<AgentInputSuggestion[]> {
    return commandSuggestions((searchTerm, options) => searchCommands(sessionId, searchTerm, options), query, kind);
}

async function commandSuggestions(
    search: (searchTerm: string, options: { limit: number; kind?: 'command' | 'skill' }) => Promise<CommandItem[]>,
    query: string,
    kind?: 'command' | 'skill',
): Promise<AgentInputSuggestion[]> {
    // Remove the "/" prefix for searching
    const searchTerm = query.slice(1);
    
    try {
        // Use the command search cache with fuzzy matching
        const commands = await search(searchTerm, { limit: COMMAND_SUGGESTION_LIMIT, kind });
        
        // Convert CommandItem to suggestion format
        return commands.map((cmd: CommandItem) => ({
            key: `${cmd.kind ?? 'command'}-${cmd.command}`,
            text: cmd.insertText ?? (cmd.kind === 'skill' ? `$${cmd.command}` : `/${cmd.command}`),
            component: () => React.createElement(CommandSuggestion, {
                command: cmd.command,
                description: cmd.description,
                prefix: cmd.kind === 'skill' ? '$' : '/'
            })
        }));
    } catch (error) {
        console.error('Error fetching command suggestions:', error);
        // Return empty array on error
        return [];
    }
}

// Suggestions for the new-session composer, before any session exists.
// Only slash commands and skills: files and people need a live session.
export async function getDraftSuggestions(source: DraftCommandSource, query: string): Promise<AgentInputSuggestion[]> {
    const search = (searchTerm: string, options: { limit: number; kind?: 'command' | 'skill' }) => searchDraftCommands(source, searchTerm, options);
    if (query.startsWith('/')) {
        return commandSuggestions(search, query);
    }
    if (query.startsWith('$')) {
        return commandSuggestions(search, query, 'skill');
    }
    return [];
}

export async function getFileMentionSuggestions(sessionId: string, query: string, onNewFiles: () => void = () => { }): Promise<AgentInputSuggestion[]> {
    // Remove the "@" prefix for searching
    const searchTerm = query.slice(1);
    
    try {
        // Use the file search cache with fuzzy matching
        const files = await searchFiles(sessionId, searchTerm, { limit: 5, onNewList: onNewFiles });
        
        // Convert FileItem to suggestion format
        return files.map((file: FileItem) => ({
            key: `file-${file.fullPath}`,
            text: `@${file.fullPath}`,  // Full path in the mention
            component: () => React.createElement(FileMentionSuggestion, {
                fileName: file.fileName,
                filePath: file.filePath,
                fileType: file.fileType
            })
        }));
    } catch (error) {
        console.error('Error fetching file suggestions:', error);
        // Return empty array on error
        return [];
    }
}

function matchesMentionSearch(person: MentionableUser, searchTerm: string): boolean {
    if (!searchTerm) {
        return true;
    }
    const displayName = getMentionableDisplayName(person).toLowerCase();
    return person.username.toLowerCase().includes(searchTerm) || displayName.includes(searchTerm);
}

export function getFriendMentionSuggestions(query: string, friends: MentionableUser[]): AgentInputSuggestion[] {
    const searchTerm = query.slice(1).trim().toLowerCase();

    return friends
        .filter(friend => matchesMentionSearch(friend, searchTerm))
        .slice(0, 5)
        .map(friend => ({
            key: `friend-${friend.id}`,
            text: `@${friend.username}`,
            component: () => React.createElement(FriendMentionSuggestion, {
                username: friend.username,
                displayName: getMentionableDisplayName(friend),
            })
        }));
}

export function getCoworkerMentionSuggestions(query: string, coworkers: MentionableUser[], friendIds: Set<string>): AgentInputSuggestion[] {
    const searchTerm = query.slice(1).trim().toLowerCase();

    return coworkers
        .filter(coworker => !friendIds.has(coworker.id))
        .filter(coworker => matchesMentionSearch(coworker, searchTerm))
        .slice(0, 5)
        .map(coworker => ({
            key: `coworker-${coworker.id}`,
            text: `@${coworker.username}`,
            component: () => React.createElement(CoworkerMentionSuggestion, {
                username: coworker.username,
                displayName: getMentionableDisplayName(coworker),
            })
        }));
}

export async function getSuggestions(sessionId: string, query: string, options: GetSuggestionsOptions = {}): Promise<AgentInputSuggestion[]> {
    console.log('💡 getSuggestions called with query:', JSON.stringify(query));
    
    if (!query || query.length === 0) {
        console.log('💡 getSuggestions: Empty query, returning empty array');
        return [];
    }
    
    // Check if it's a command or skill discovery query (starts with /)
    if (query.startsWith('/')) {
        console.log('💡 getSuggestions: Command detected');
        const result = await getCommandSuggestions(sessionId, query);
        console.log('💡 getSuggestions: Command suggestions:', JSON.stringify(result.map(r => ({
            key: r.key,
            text: r.text,
            component: '[Function]'
        })), null, 2));
        return result;
    }

    // Check if it's an explicit skill query (starts with $)
    if (query.startsWith('$')) {
        console.log('💡 getSuggestions: Skill detected');
        return getCommandSuggestions(sessionId, query, 'skill');
    }
    
    // Check if it's a friend/file mention (starts with @)
    if (query.startsWith('@')) {
        console.log('💡 getSuggestions: Friend/file mention detected');
        const friends = options.friends ?? [];
        const friendSuggestions = options.includeFriends === false
            ? []
            : getFriendMentionSuggestions(query, friends);
        const friendIds = new Set(friends.map(friend => friend.id));
        const coworkerSuggestions = options.includeFriends === false
            ? []
            : getCoworkerMentionSuggestions(query, options.companyMembers ?? [], friendIds);
        // People suggestions are computed locally and must not wait on the
        // machine round-trip for files: this searches the file list at hand,
        // and onNewFiles tells when a late one makes it worth asking again.
        const fileSuggestions = await getFileMentionSuggestions(sessionId, query, options.onNewFiles);
        const result = [...friendSuggestions, ...coworkerSuggestions, ...fileSuggestions];
        console.log('💡 getSuggestions: Mention suggestions:', JSON.stringify(result.map(r => ({
            key: r.key,
            text: r.text,
            component: '[Function]'
        })), null, 2));
        return result;
    }
    
    // No suggestions for other queries
    console.log('💡 getSuggestions: No matching prefix, returning empty array');
    return [];
}
