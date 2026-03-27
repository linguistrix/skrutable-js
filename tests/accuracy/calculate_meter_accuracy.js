import { readFileSync, readdirSync, statSync, writeFileSync } from 'fs';
import { join } from 'path';
import { Skrutable } from '../../src/index.js';

// Function to recursively find all JSON files in a directory
function findJsonFiles(dirPath) {
  const jsonFiles = [];

  try {
    const items = readdirSync(dirPath);

    for (const item of items) {
      const fullPath = join(dirPath, item);
      const stat = statSync(fullPath);

      if (stat.isDirectory()) {
        jsonFiles.push(...findJsonFiles(fullPath));
      } else if (item.endsWith('.json')) {
        jsonFiles.push(fullPath);
      }
    }
  } catch (error) {
    console.warn(`Warning: Could not read directory ${dirPath}: ${error.message}`);
  }

  return jsonFiles;
}

function readJsonFile(filePath) {
  try {
    const content = readFileSync(filePath, 'utf8');
    const data = JSON.parse(content);
    return data.data;
  } catch (error) {
    console.warn(`Warning: Could not read or parse ${filePath}: ${error.message}`);
    return [];
  }
}

function extractVersesFromData(data, filePath) {
  const verses = [];
  if (Array.isArray(data)) {
    data.forEach((item) => {
      if (item.v && item.ch) {
        verses.push({
          text: item.v,
          expected_meter: item.ch.n.split(' ')[0],
          source_file: filePath,
        });
      }
    });
  }
  return verses;
}

async function calculateMeterAccuracy() {
  const sourceDir = process.argv[2] || '/mnt/d/sanskrit/sanskritsahitya-com/data';
  const resplitOption = process.argv[3] || 'resplit_lite';

  console.log(`Searching for JSON files in: ${sourceDir}`);

  const jsonFiles = findJsonFiles(sourceDir);

  if (jsonFiles.length === 0) {
    console.error('No JSON files found in the specified directory!');
    return;
  }

  console.log(`Found ${jsonFiles.length} JSON files`);

  let allVerses = [];

  for (const filePath of jsonFiles) {
    if (!filePath.match(/(mahab)|(rama)/)) {
      console.log(`Reading: ${filePath}`);
      const fileData = readJsonFile(filePath);
      const verses = extractVersesFromData(fileData, filePath);
      allVerses.push(...verses);
    }
  }

  if (allVerses.length === 0) {
    console.error('No verses found in the JSON files!');
    return;
  }

  console.log(`\nTotal verses found: ${allVerses.length}`);
  console.log(`Resplit option: ${resplitOption}`);
  console.log('Starting meter identification accuracy calculation...\n');

  const skrutable = new Skrutable();

  const results = [];
  let correctPredictions = 0;
  let totalPredictions = 0;
  let totalIdentifyMs = 0;

  const meterMismatches = new Map();

  console.log(`\nProcessing ${allVerses.length} verses...`);

  for (let i = 0; i < allVerses.length; i++) {
    const item = allVerses[i];

    const progress = Math.floor((i / allVerses.length) * 50);
    const bar = '█'.repeat(progress) + '░'.repeat(50 - progress);
    const percentage = ((i / allVerses.length) * 100).toFixed(1);
    process.stdout.write(`\r[${bar}] ${percentage}% (${i + 1}/${allVerses.length})`);

    try {
      let verse, predictedMeter, isCorrect = false;

      for (const keepMidPoint of [true, false]) {
        const t0 = performance.now();
        verse = skrutable.identifyMeter(item.text, 'DEV', resplitOption, keepMidPoint);
        totalIdentifyMs += performance.now() - t0;
        predictedMeter = skrutable.transliterate(verse.meterLabel.split(' ')[0], 'IAST', 'DEV') || 'unknown';
        isCorrect = predictedMeter == item.expected_meter;
        if (isCorrect) break;
      }

      if (isCorrect) {
        correctPredictions++;
      } else {
        const expectedMeter = item.expected_meter;
        if (!meterMismatches.has(expectedMeter)) {
          meterMismatches.set(expectedMeter, new Map());
        }
        const expectedMeterMap = meterMismatches.get(expectedMeter);
        expectedMeterMap.set(predictedMeter, (expectedMeterMap.get(predictedMeter) || 0) + 1);
      }

      totalPredictions++;

      results.push({
        index: i + 1,
        text: item.text,
        expectedMeter: item.expected_meter,
        predictedMeter: predictedMeter,
        isCorrect: isCorrect,
        sourceFile: item.source_file,
        verse: verse
      });

    } catch (error) {
      console.log(`Error processing verse: ${error.message}`);
      results.push({
        index: i + 1,
        text: item.text,
        expectedMeter: item.expected_meter,
        predictedMeter: 'ERROR',
        isCorrect: false,
        sourceFile: item.source_file,
        error: error.message
      });
    }
  }

  process.stdout.write(`\r[${'█'.repeat(50)}] 100.0% (${allVerses.length}/${allVerses.length})\n`);

  const accuracy = totalPredictions > 0 ? (correctPredictions / totalPredictions) * 100 : 0;
  const avgMsPerVerse = totalPredictions > 0 ? totalIdentifyMs / totalPredictions : 0;

  console.log('='.repeat(60));
  console.log('ACCURACY METRICS SUMMARY');
  console.log('='.repeat(60));
  console.log(`Total verses processed: ${totalPredictions}`);
  console.log(`Correct predictions: ${correctPredictions}`);
  console.log(`Accuracy: ${accuracy.toFixed(2)}%`);
  console.log(`Total identifyMeter time: ${(totalIdentifyMs / 1000).toFixed(2)}s`);
  console.log(`Average per verse: ${avgMsPerVerse.toFixed(3)}ms`);
  console.log(`Files processed: ${jsonFiles.length}`);
  console.log('='.repeat(60));

  console.log('\nRESULTS BY FILE:');
  console.log('-'.repeat(60));
  const fileStats = {};
  results.forEach(result => {
    const file = result.sourceFile;
    if (!fileStats[file]) {
      fileStats[file] = { total: 0, correct: 0, errors: 0 };
    }
    fileStats[file].total++;
    if (result.error) {
      fileStats[file].errors++;
    } else if (result.isCorrect) {
      fileStats[file].correct++;
    }
  });

  Object.entries(fileStats).forEach(([file, stats]) => {
    const fileAccuracy = stats.total > 0 ? (stats.correct / stats.total) * 100 : 0;
    console.log(`${file}:`);
    console.log(`  Total: ${stats.total}, Correct: ${stats.correct}, Errors: ${stats.errors}, Accuracy: ${fileAccuracy.toFixed(2)}%`);
  });

  console.log('\nMETER MISMATCH ANALYSIS:');
  console.log('-'.repeat(60));

  if (meterMismatches.size === 0) {
    console.log('No meter mismatches found!');
  } else {
    const mismatchArray = Array.from(meterMismatches.entries()).map(([expectedMeter, predictedMap]) => {
      const totalMismatches = Array.from(predictedMap.values()).reduce((sum, count) => sum + count, 0);
      return {
        expectedMeter,
        totalMismatches,
        predictions: Array.from(predictedMap.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([predicted, count]) => ({ predicted, count }))
      };
    }).sort((a, b) => b.totalMismatches - a.totalMismatches);

    mismatchArray.forEach(({ expectedMeter, totalMismatches, predictions }) => {
      console.log(`\nExpected: "${expectedMeter}" (${totalMismatches} total mismatches)`);
      predictions.forEach(({ predicted, count }) => {
        const percentage = ((count / totalMismatches) * 100).toFixed(1);
        console.log(`  → Predicted as "${predicted}": ${count} times (${percentage}%)`);
      });
    });
  }

  const meterMismatchesObj = {};
  meterMismatches.forEach((predictedMap, expectedMeter) => {
    meterMismatchesObj[expectedMeter] = {};
    predictedMap.forEach((count, predictedMeter) => {
      meterMismatchesObj[expectedMeter][predictedMeter] = count;
    });
  });

  const incorrectPredictions = results.filter(r => !r.isCorrect && !r.error);
  let tsvContent = 'File\tVerse\tExpected\tPredicted\n';
  incorrectPredictions.forEach(result => {
    const escapedVerse = result.text.replace(/\t/g, ' ').replace(/\n/g, ' ').replace(/\r/g, ' ');
    const escapedFile = result.sourceFile.replace(/\t/g, ' ');
    tsvContent += `${escapedFile}\t${escapedVerse}\t${result.expectedMeter}\t${result.predictedMeter}\n`;
  });

  writeFileSync('./incorrect_predictions.tsv', tsvContent, 'utf8');
  console.log(`\nIncorrect predictions saved to incorrect_predictions.tsv (${incorrectPredictions.length} entries)`);

  writeFileSync('./meter_accuracy_results.json', JSON.stringify({
    summary: {
      totalVerses: totalPredictions,
      correctPredictions: correctPredictions,
      accuracy: accuracy,
      filesProcessed: jsonFiles.length
    },
    fileStats: fileStats,
    meterMismatches: meterMismatchesObj,
  }, null, 2));
  console.log('Results saved to meter_accuracy_results.json');
}

calculateMeterAccuracy().catch(console.error);
