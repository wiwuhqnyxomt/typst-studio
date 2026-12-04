export function isValidProjectFilePath(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    // a sanitizer — control characters are exactly what it refuses in a project path
    // biome-ignore lint/suspicious/noControlCharactersInRegex: a sanitizer.
    !/[\\\x00-\x1f\x7f]/.test(name) &&
    name.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
  );
}

export function projectHasFilePath(project: { files: Array<{ name: string }> }, name: string): boolean {
  return project.files.some((file) => file.name === name);
}

export function projectFilePathsError(files: Array<{ name: unknown }>): string | null {
  const names = new Set<string>();
  for (const file of files) {
    if (!isValidProjectFilePath(file.name)) return 'Invalid file path.';
    if (names.has(file.name)) return `A file named "${file.name}" already exists.`;
    names.add(file.name);
  }
  return null;
}
