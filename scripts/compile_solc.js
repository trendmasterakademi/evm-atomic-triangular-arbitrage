const fs = require('fs');
const path = require('path');
const solc = require('solc');

function findImports(importPath) {
  let fullPath;
  if (importPath.startsWith('@openzeppelin/')) {
    fullPath = path.resolve(__dirname, '..', 'node_modules', importPath);
  } else if (importPath.startsWith('./') || importPath.startsWith('../')) {
    fullPath = path.resolve(__dirname, '..', 'contracts', importPath);
  } else {
    fullPath = path.resolve(__dirname, '..', importPath);
  }

  if (fs.existsSync(fullPath)) {
    return { contents: fs.readFileSync(fullPath, 'utf8') };
  }
  
  // Secondary search in contracts directory
  const altPath = path.resolve(__dirname, '..', 'contracts', path.basename(importPath));
  if (fs.existsSync(altPath)) {
    return { contents: fs.readFileSync(altPath, 'utf8') };
  }

  return { error: 'File not found: ' + fullPath };
}

function compileContract(contractRelPath, contractName) {
  const contractFullPath = path.resolve(__dirname, '..', contractRelPath);
  if (!fs.existsSync(contractFullPath)) {
    throw new Error('Contract file not found: ' + contractFullPath);
  }

  const source = fs.readFileSync(contractFullPath, 'utf8');
  const input = {
    language: 'Solidity',
    sources: {
      [contractRelPath]: { content: source }
    },
    settings: {
      optimizer: { enabled: true, runs: 500 },
      evmVersion: 'cancun',
      viaIR: true,
      outputSelection: {
        '*': {
          '*': ['abi', 'evm.bytecode']
        }
      }
    }
  };

  console.log(`[Compile] Compiling ${contractRelPath} (${contractName}) with solc 0.8.26 cancun + viaIR...`);
  const output = JSON.parse(solc.compile(JSON.stringify(input), { import: findImports }));

  if (output.errors) {
    let hasErr = false;
    for (const e of output.errors) {
      if (e.severity === 'error') {
        hasErr = true;
        console.error('❌ COMPILE ERROR:', e.formattedMessage);
      } else {
        // Suppress benign transient storage composability warning
        if (!e.formattedMessage.includes('Transient storage as defined by EIP-1153')) {
          console.warn('⚠️ WARN:', e.formattedMessage);
        }
      }
    }
    if (hasErr) process.exit(1);
  }

  const compiled = output.contracts[contractRelPath][contractName];
  if (!compiled) {
    throw new Error(`Contract ${contractName} not found in compilation output!`);
  }

  const artifactDir = path.resolve(__dirname, '..', 'artifacts', path.dirname(contractRelPath), `${path.basename(contractRelPath)}`);
  fs.mkdirSync(artifactDir, { recursive: true });
  const artifactPath = path.join(artifactDir, `${contractName}.json`);

  const artifactData = {
    contractName,
    abi: compiled.abi,
    bytecode: compiled.evm.bytecode.object
  };

  fs.writeFileSync(artifactPath, JSON.stringify(artifactData, null, 2), 'utf8');
  console.log(`✅ Success! Artifact saved to ${artifactPath}`);
  console.log(`   Bytecode length: ${artifactData.bytecode.length / 2} bytes`);
  return artifactData;
}

if (require.main === module) {
  compileContract('contracts/TriangularArbitrage.sol', 'TriangularArbitrage');
}

module.exports = { compileContract };
