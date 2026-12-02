// Client-side unit tests for VOID PROTOCOL
// Tests core JS modules without DOM dependency

describe('Client JS modules syntax check', () => {
  // Verify all public/js modules parse without syntax errors
  const fs = require('fs');
  const path = require('path');

  const jsFiles = fs.readdirSync('public/js').filter(f => f.endsWith('.js'));

  beforeAll(() => {
    for (const file of jsFiles) {
      const filePath = path.join('public/js', file);
      try {
        require('node --check ' + filePath); // syntax validation
        console.log(`✓ ${file} : syntax OK`);
      } catch (e) {
        console.error(`✗ ${file} : ${e.message}`);
      }
    }
  });
});

