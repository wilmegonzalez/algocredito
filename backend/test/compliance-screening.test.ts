import assert from 'node:assert/strict';
import test from 'node:test';
import { parseScreeningList, screeningRedirect, type SourceCode } from '../src/modules/compliance/screening-sources.js';
import { prepareEntry, screeningCandidates } from '../src/modules/compliance/screening-match.js';

const ofacRoot = 'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/XML';
const xml = (body:string,count=1) => Buffer.from(`<sdnList xmlns="${ofacRoot}"><publshInformation><Record_Count>${count}</Record_Count></publshInformation>${body}</sdnList>`);
const individual = `<sdnEntry><uid>20</uid><firstName>Viktor</firstName><lastName>Dumarin</lastName>
<akaList><aka><firstName>Виктор</firstName><lastName>Думарин</lastName></aka></akaList>
<idList><id><idNumber>DO-000034</idNumber></id></idList><nationalityList><nationality><country>Dominican Republic</country></nationality></nationalityList>
<dateOfBirthList><dateOfBirthItem><dateOfBirth>1 Jan 1980</dateOfBirth></dateOfBirthItem></dateOfBirthList></sdnEntry>`;

test('OFAC reads aliases, documents, citizenship and birth dates', () => {
  for (const code of ['OFAC-SDN','OFAC-NON-SDN'] as const) {
    assert.deepEqual(parseScreeningList(code,xml(individual)),[{id:'20',names:['Виктор Думарин','Viktor Dumarin'],
      documents:['DO-000034'],countries:['Dominican Republic'],dates:['1 Jan 1980']}]);
  }
});

test('UN and EU parse synthetic XML without requiring customer data', () => {
  const examples: [SourceCode,string,string][] = [
    ['UN','<CONSOLIDATED_LIST><INDIVIDUALS><INDIVIDUAL><DATAID>01</DATAID><FIRST_NAME>TEST</FIRST_NAME><SECOND_NAME>EXAMPLE</SECOND_NAME><INDIVIDUAL_ALIAS><ALIAS_NAME>ALIAS TEST</ALIAS_NAME></INDIVIDUAL_ALIAS><INDIVIDUAL_DATE_OF_BIRTH><DATE>1990-01-05</DATE></INDIVIDUAL_DATE_OF_BIRTH></INDIVIDUAL></INDIVIDUALS></CONSOLIDATED_LIST>','TEST EXAMPLE'],
    ['EU','<export><sanctionEntity euReferenceNumber="EU.1"><nameAlias wholeName="EXAMPLE TEST"/><identification number="A1234"/><birthdate birthdate="1990-01-05"/><citizenship countryIso2Code="DO"/></sanctionEntity></export>','EXAMPLE TEST']
  ];
  for (const [code,body,name] of examples) assert.ok(parseScreeningList(code,Buffer.from(body))[0]?.names.includes(name));
});

test('strict parsing rejects empty or truncated files, DTD, duplicate records and count mismatches', () => {
  const documents=[xml('',0),xml(individual,2),xml(individual+individual,2),Buffer.from(xml(individual).subarray(0,-4)),
    Buffer.from('<!DOCTYPE sdnList><sdnList/>'),Buffer.from([0xff,0xfe])];
  for(const data of documents) assert.throws(()=>parseScreeningList('OFAC-SDN',data));
});

test('allows only the documented OFAC publication bucket, file and HTTPS',()=>{
  const path='/Published/11211111-1111-4111-8111-111111111163/2026-11-25/11111111-1111-4111-8111-111111111163/SDN.XML';
  const official='https://wc2h-sls-prod-public-published.s3.us-gov-west-1.amazonaws.com'+path;
  assert.ok(screeningRedirect('OFAC-SDN',official));
  assert.equal(screeningRedirect('OFAC-NON-SDN',official),undefined);
  assert.equal(screeningRedirect('EU',official),undefined);
  assert.equal(screeningRedirect('OFAC-SDN',official.replace('https','http')),undefined);
  assert.equal(screeningRedirect('OFAC-SDN','https://mirror.example.test'+path),undefined);
});

test('returns explainable candidates for exact and similar names, transliteration and normalized document',()=>{
  const source={source:'OFAC-SDN' as const,version:'synthetic',entries:parseScreeningList('OFAC-SDN',xml(individual)).map(prepareEntry)};
  const match = (name:string, document:string|null=null) =>
    screeningCandidates({name,document,country:'DO',dob:'1980-01-01'},[source]).items[0]?.signals;
  assert.deepEqual(match('Dumarin, Víktor'),['EXACT_NAME','NATIONALITY','DOB']);
  assert.deepEqual(match('Viktor Dumaren'),['SIMILAR_NAME','NATIONALITY','DOB']);
  assert.deepEqual(match('Someone else','do 000034'),['DOCUMENT','NATIONALITY','DOB']);
  assert.equal(match('Someone else'),undefined);
  const transliterated={...source,entries:source.entries.map(({entry})=>prepareEntry({...entry,names:['Виктор Думарин']}))};
  assert.equal(screeningCandidates({name:'Viktor Dumarin',document:null,country:null,dob:null},[transliterated]).items[0]?.signals[0],'TRANSLITERATION');
  assert.deepEqual(screeningCandidates({name:'Viktor Dumarin',document:null,country:null,dob:null},[source],0),{items:[],truncated:true});
});
