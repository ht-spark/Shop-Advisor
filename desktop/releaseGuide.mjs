export function releaseGuide(markdown) {
  return markdown.replace(/<!-- desktop-demo -->[\s\S]*?<!-- \/desktop-demo -->/g, '');
}
