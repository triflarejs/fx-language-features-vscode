(function (Scratch) {
  'use strict';

  class FixtureTools {
    getInfo() {
      return {
        id: 'fixtureTools',
        name: 'Fixture Tools',
        blocks: [
          {
            opcode: 'greet',
            blockType: Scratch.BlockType.COMMAND,
            text: 'greet [NAME]',
            arguments: {
              NAME: { type: Scratch.ArgumentType.STRING, defaultValue: 'world' },
            },
          },
          {
            opcode: 'double',
            blockType: Scratch.BlockType.REPORTER,
            text: 'double [N]',
            arguments: {
              N: { type: Scratch.ArgumentType.NUMBER, defaultValue: 2 },
            },
          },
        ],
      };
    }

    greet(args) {
      console.log('hello ' + String(args.NAME));
    }

    double(args) {
      return Number(args.N) * 2;
    }
  }

  Scratch.extensions.register(new FixtureTools());
})(Scratch);
