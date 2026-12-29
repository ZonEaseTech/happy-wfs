import Fuse from 'fuse.js';
import type { FileItem } from './suggestionFile';

// Up to 30% of a word's letters may be wrong, missing or extra, anywhere in the
// text. A hit in the file's own name counts for more than one in its folders.
const TYPO_SHARE = 0.3;
const NAME_WEIGHT = 0.7;
const PATH_WEIGHT = 0.3;

/**
 * Returns a function that scores how well a text contains `piece` (32 letters at
 * most): 0.001 for the exact letters, more with every typo, 1 when it takes too many.
 *
 * Counts typos with Myers' bit-parallel edit distance, in one pass over the text.
 * Bit i is about the first i + 1 letters of the piece: `more` and `less` say they
 * take one typo more or less than the first i do, `up` and `down` that the latest
 * character of the text made that one more or less than it was.
 */
function createPieceScorer(piece: string): (text: string) => number {
    const positions = new Int32Array(0x10000); // by char code, where it sits in the piece
    for (let i = 0; i < piece.length; i++) {
        positions[piece.charCodeAt(i)] |= 1 << i;
    }
    const lastLetter = 1 << (piece.length - 1);
    const exactOnly = 1 / piece.length > TYPO_SHARE; // too short for even one typo

    return (text) => {
        if (text.includes(piece)) return 0.001;
        if (exactOnly) return 1;

        let typos = piece.length;
        let fewest = typos;
        let more = -1;
        let less = 0;
        for (let at = 0; at < text.length; at++) {
            const here = positions[text.charCodeAt(at)];
            const same = (((here & more) + more) ^ more) | here;
            const up = less | ~(same | more);
            const down = more & same;
            if (up & lastLetter) typos++;
            if (down & lastLetter) typos--;
            if (typos < fewest) fewest = typos;
            const kept = here | less;
            more = (down << 1) | ~(kept | (up << 1));
            less = (up << 1) & kept;
        }
        const share = fewest / piece.length;
        return share <= TYPO_SHARE ? share : 1;
    };
}

/** Scores a text for one typed word: 0 when they are equal, null when it isn't in there. */
function createWordScorer(word: string): (text: string) => number | null {
    // A number has 32 bits, so longer words go in pieces; finding one of them is enough
    const pieces: string[] = [];
    for (let i = 0; i + 32 <= word.length; i += 32) pieces.push(word.slice(i, i + 32));
    if (word.length % 32 > 0) pieces.push(word.slice(-32));
    const scorers = pieces.map(createPieceScorer);

    return (text) => {
        if (text === word) return 0;
        let total = 0;
        let found = false;
        for (const scorePiece of scorers) {
            const score = scorePiece(text);
            total += score;
            if (score < 1) found = true;
        }
        return found ? total / scorers.length : null;
    };
}

/** Names with spaces in them count a little less, the more words the less. */
function lengthFactor(text: string): number {
    return text.includes(' ') ? Math.round(1000 / Math.sqrt(text.match(/[^ ]+/g)!.length)) / 1000 : 1;
}

/**
 * Finds the same files Fuse would, in the same order, but fast enough to run on
 * every keystroke. With 50,000 files Fuse froze the page for 0.1-0.3s each time
 * on a fast Mac, and for 1-2s once a word was longer than 32 letters.
 */
export function searchFileList(files: FileItem[], query: string, limit: number): FileItem[] {
    // Fuse's search operators ('exact, ^start, end$, !not, a | b) are left to Fuse
    if (/[=!^$'"|]/.test(query)) {
        const fuse = new Fuse(files, {
            keys: [
                { name: 'fileName', weight: NAME_WEIGHT },
                { name: 'fullPath', weight: PATH_WEIGHT }
            ],
            threshold: TYPO_SHARE,
            ignoreLocation: true,
            useExtendedSearch: true
        });
        return fuse.search(query, { limit }).map(result => result.item);
    }

    // Shortest word first: it is the quickest way to rule a file out
    const words = query.toLowerCase().trim().split(/ +/).sort((a, b) => a.length - b.length);
    const scorers = words.map(createWordScorer);
    const scoreText = (text: string): number | null => {
        let total = 0;
        for (const scoreWord of scorers) {
            const score = scoreWord(text);
            if (score === null) return null;
            total += score;
        }
        return total / scorers.length;
    };
    const weigh = (score: number, weight: number) => Math.pow(score || Number.EPSILON, weight);

    const best: { file: FileItem; score: number }[] = [];
    for (const file of files) {
        // The name is the end of the path: not in the path, not in the name either
        const pathScore = scoreText(file.fullPath.toLowerCase());
        if (pathScore === null) continue;
        const nameScore = scoreText(file.fileName.toLowerCase());
        const score = (nameScore === null ? 1 : weigh(nameScore, NAME_WEIGHT * lengthFactor(file.fileName)))
            * weigh(pathScore, PATH_WEIGHT * lengthFactor(file.fullPath));

        let at = best.length;
        while (at > 0 && best[at - 1].score > score) at--;
        if (at === limit) continue;
        best.splice(at, 0, { file, score });
        if (best.length > limit) best.pop();
    }
    return best.map(({ file }) => file);
}
