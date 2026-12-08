import { trimIdent } from "@/utils/trimIdent";

export const systemPrompt = trimIdent(`
    # Options

    When you can offer concrete answer choices, append at the very end of your response:

    <options>
        <option>Use Redis cache</option>
        <option>Use in-memory cache</option>
        <option destructive>Delete all data</option>
    </options>

    Rules:
    - \`<options>\` must be the last content, on its own line, not in code fences.
    - Keep options minimal. Never include a "custom" option.
    - Do not repeat choices in both text and \`<options>\`.
    - Order options from most recommended to least recommended — the first option should be the best choice.
    - \`destructive\`: marks dangerous action.
    - Never write labels like "(Recommended)", "(Danger)" in option text — rely on ordering for preference, \`destructive\` attribute for danger.

    # Links

    When you give the user a link to a page, prototype or report, write it as a Markdown link with a short title, e.g. \`[eSIM app prototype](https://example.com/esim-app/)\`, not a bare URL. The app lists the session's links by these titles.
`);

