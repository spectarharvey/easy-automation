/**
 * Counts the unique variables (e.g., {{1}}, {{2}}) in a WhatsApp template.
 * @param components The JSON components array from the template.
 * @returns An object containing counts for header, body, and total variables.
 */
export function getTemplateVariableCounts(components: any[]) {
  let headerVars = 0;
  let bodyVars = 0;

  // Regex to find patterns like {{1}}, {{2}}
  const regex = /{{(\d+)}}/g;

  if (!Array.isArray(components)) {
    return { headerVars: 0, bodyVars: 0, total: 0 };
  }

  components.forEach((comp) => {
    if (comp.text) {
      // Find all matches in the text string
      const matches = comp.text.match(regex);
      
      if (matches) {
        // Use a Set so if {{1}} appears twice, it only counts as 1 variable
        const uniqueVars = new Set(matches).size;

        if (comp.type === "HEADER") {
          headerVars = uniqueVars;
        } else if (comp.type === "BODY") {
          bodyVars = uniqueVars;
        }
      }
    }
  });

  return {
    headerVars,
    bodyVars,
    total: headerVars + bodyVars,
  };
}

/**
 * Maps each unique variable (e.g., "1", "2") to its component type (e.g., "HEADER", "BODY").
 * @param components The JSON components array from the template.
 * @returns An object like { "1": "HEADER", "2": "BODY" }.
 */
export function getTemplateVariableMap(components: any[]) {
  const map: Record<string, string> = {};

  if (!Array.isArray(components)) return map;

  components.forEach((comp) => {
    if (comp.text) {
      const regex = /{{(\d+)}}/g;
      let match;
      while ((match = regex.exec(comp.text)) !== null) {
        map[match[1]] = comp.type.toUpperCase();
      }
    }
  });

  return map;
}

/**
 * Compiles a raw template string into a final message by replacing variables
 * based on the saved database mappings and the live event data.
 * USED FOR: Unofficial WhatsApp text generation.
 */
export function compileWhatsAppMessage(
  templateBody: string, 
  dbMappings: Record<string, string>, 
  liveData: any 
): string {
  let finalMessage = templateBody;

  // Find all variables like {{1}}, {{2}} in the template
  const matches = templateBody.match(/{{[0-9]+}}/g) || [];

  matches.forEach((match) => {
    // Extract the number (e.g., "{{1}}" -> "1")
    const varIndex = match.replace(/[{}]/g, ''); 
    
    // Look up what this variable is mapped to in the DB (e.g., "client.name")
    const mappedKey = dbMappings[varIndex]; 

    let replacementValue = "";

    // 🟢 SMART FALLBACK: If liveData is already indexed by variable number (e.g. {"1": "Val"}), use it.
    // Otherwise look up the mapped key (e.g. {"client.name": "Val"}).
    if (liveData[varIndex] !== undefined && liveData[varIndex] !== null) {
      replacementValue = String(liveData[varIndex]);
    } else if (mappedKey && liveData[mappedKey] !== undefined && liveData[mappedKey] !== null) {
      replacementValue = String(liveData[mappedKey]);
    }

    // Replace {{1}} with the actual value
    finalMessage = finalMessage.replace(match, replacementValue);
  });

  return finalMessage;
}