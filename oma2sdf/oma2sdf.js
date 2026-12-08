/**
 * OMA model to SDF converter
 * @author Ari Keränen
 */

const fs = require('fs');
const xmldoc = require('xmldoc');
const debug = require('debug')('oma2sdf');

const TITLE_PREFIX = "OMA LwM2M";
const VERSION = "2026-05-19";
const LWM2M_SDF_NS = "https://models.openmobilealliance.org/";
const LWM2M_NS_PREFIX = "oma";
const OMA_TYPES_NS = "https://models.openmobilealliance.org/#/sdfData/";
const OMA_TYPES_PREFIX = "omatypes";

const SDF_FILE_PREFIX = "sdfobject-";
const SDF_FILE_SUFFIX = ".sdf.json";

/* How to convert Object names into SDF compatible names */
const NAMEFIX_RE = new RegExp('[\\s,\\/]', "g");
const NAMEFIX_CHAR = "_";

/* default values if can't parse from input file */
const DEF_COPYRIGHT = "Copyright (c) 2018-2020 OMA";
const DEF_LICENSE = "BSD-3-Clause";

const READ_COPYR_FROM_FILE = true;

/* range of LwM2M/OMA re-usable resource IDs */
const RE_RES_MIN = 2048
const RE_RES_MAX = 26240

/* add OMA/LWM2M namespace info? */
const USE_LWM2M_NS = true;
/** add ID numbers to definitions? */
const USE_LWM2M_IDS = true;
/** use local (instead of global) version of sdfRequired */
const USE_LOCAL_SDFREQ = true;

exports.createSdf = createSdf;

if (require.main === module) { /* run as stand-alone? */
  let inFiles = process.argv.slice(2);
  if (inFiles.length == 1) { /* file as command line parameter */
    try {
      let data = fs.readFileSync(inFiles[0], {encoding: 'utf-8'});
      let sdf = createSdf(data, READ_COPYR_FROM_FILE);
      console.log(JSON.stringify(sdf, null, 2));
    } catch (err) {
      console.error("Can't convert. " + err);
      process.exitCode = 1;
    }
  }
  else if (inFiles.length > 1) { /* set of files as parameter */
    let written = new Set();
    inFiles.forEach(inFile => {
      try {
        let data = fs.readFileSync(inFile, {encoding: 'utf-8'});
        let sdf = createSdf(data, READ_COPYR_FROM_FILE);
        let sdfObjName = Object.getOwnPropertyNames(sdf.sdfObject)[0];
        let objname = sdfObjName.toLocaleLowerCase();
        let outFile = SDF_FILE_PREFIX + objname + SDF_FILE_SUFFIX;
        if (written.has(outFile)) {
          /* another object with the same name was already written in
            this run; add the object ID so that neither result is lost */
          outFile = SDF_FILE_PREFIX + objname + "-" +
            sdf.sdfObject[sdfObjName]["oma:id"] + SDF_FILE_SUFFIX;
          console.error("Object name in " + inFile +
            " already used; writing " + outFile);
        }
        written.add(outFile);
        debug("Outfile: " + outFile);
        fs.writeFileSync(outFile, JSON.stringify(sdf, null, 2));
      } catch (err) {
        console.error("Can't convert file " + inFile + ". "  + err);
        process.exitCode = 1;
      }
    });
  }
  else {
    console.error("Usage: node oma2sdf.js <lwm2m-object.xml> [more.xml ...]\n" +
      "  One file: SDF to stdout. Several files: one " + SDF_FILE_PREFIX +
      "<name>" + SDF_FILE_SUFFIX + " each.");
    process.exitCode = 1;
  }
}

/**
 * Creates SDF object document based on the given LwM2M object
 * schema document
 * @param data The LwM2M object schema document as UTF-8
 * @returns SDF document as JSON object
 */
function createSdf(data, copyrFromFile, licenseFromFile,
    reusableResRefs) {
  let doc = new xmldoc.XmlDocument(data);
  let sdf = {};
  let xmlObj = doc.childNamed("Object");
  let sdfObj = {};
  let objName = xmlObj.childNamed("Name").val;
  /* use underscores for spaces in JSON names */
  let objJSONName = objName.replace(NAMEFIX_RE, NAMEFIX_CHAR);
  let copyRight = DEF_COPYRIGHT;
  let license = DEF_LICENSE;
  let objectID = xmlObj.childNamed("ObjectID").val;

  /* hacky way to extract copyright and license info from XML comment */
  let copyStart = data.indexOf("\nCopyright");
  let copyEnd = data.indexOf('\n', copyStart + 1);
  if (copyStart > 1) { /* Found copyright line */
    /* try to read copy right and license from file? */
    if (copyrFromFile) {
      copyRight = data.substring(copyStart, copyEnd).trim();
    }
    if (licenseFromFile) {
      license = data.substring(copyEnd, data.indexOf("-->")).trim();
    }
  }

  sdf.info = {
    "title":  TITLE_PREFIX + " " + xmlObj.childNamed("Name").val +
      " (Object ID " + objectID + ")" ,
    "version": VERSION,
    "copyright": copyRight,
    "license": license
  }

  if (USE_LWM2M_NS) {
    sdf.namespace = {};
    sdf.namespace[LWM2M_NS_PREFIX] = LWM2M_SDF_NS;
    sdf.defaultNamespace = LWM2M_NS_PREFIX;
  }

  sdfObj[objJSONName] = {
    "label" : objName,
    "description" : xmlObj.childNamed("Description1").val.trim()
  };

  if (USE_LWM2M_IDS) {
    sdfObj[objJSONName]["oma:id"] = parseInt(objectID);
  }

  sdf.sdfObject = sdfObj;

  addResources(xmlObj, sdf, objJSONName, reusableResRefs);

  /* add omatypes namespace only if it's actually referenced */
  if (USE_LWM2M_NS && JSON.stringify(sdf).includes(OMA_TYPES_PREFIX + ":")) {
    sdf.namespace[OMA_TYPES_PREFIX] = OMA_TYPES_NS;
  }

  return sdf;
};

/**
 * Adds resources from the XML object to the SDF object
 * @param xmlObj The LwM2M XML object where to get resource info
 * @param sdf The SDF document where to store resource info
 * @param objJSONName The JSON formatted name of the object
 * @param reusableResRefs OMA re-usable resources using references
 *  (not inlined)
 */
function addResources(xmlObj, sdf, objJSONName, reusableResRefs) {
  let sdfObj = sdf.sdfObject[objJSONName];
  let objJsonPathRoot = "#/sdfObject/" + objJSONName + "/";
  let objProplist = sdfObj.sdfProperty = {};
  let objActlist = sdfObj.sdfAction = {};
  let reqList = sdfObj.sdfRequired = [];
  let sdfProplist;
  let sdfActlist;
  let sdfReqProps = [];
  let sdfReqActions = [];

  if (reusableResRefs) {
    sdfProplist = sdf.sdfProperty = {};
    sdfActlist = sdf.sdfAction = {};
  }

  xmlObj.childNamed("Resources").children.forEach(res => {
    if (res.type === "text" || res.type === "comment") {
      return;
    }

    let name = res.childNamed("Name").val;
    let JSONName = name.replace(NAMEFIX_RE, NAMEFIX_CHAR);
    let isAction = res.childNamed("Operations").val.includes("E");
    let list = isAction ? objActlist : objProplist;
    let affType = (isAction ? "sdfAction" : "sdfProperty");

    if (reusableResRefs &&
        res.attr.ID >= RE_RES_MIN && res.attr.ID <= RE_RES_MAX) {
      /* for re-usable resources add pointer and further details to
        the top-level props/actions */
      list[JSONName] = {
        "sdfRef" : objJsonPathRoot + affType + "/" + JSONName
      }
      list = isAction ? sdfActlist : sdfProplist;
    }

    let odmItem = list[JSONName] = {
      "label": name,
      "description": res.childNamed("Description").val.trim(),
    }

    if (USE_LWM2M_IDS) {
      odmItem["oma:id"] = parseInt(res.attr.ID);
    }

    if (!isOptional(res)) {
      if (USE_LOCAL_SDFREQ) {
        if (isAction) {
          sdfReqActions.push(JSONName);
        } else {
          sdfReqProps.push(JSONName);
        }
      } else {
        reqList.push(objJsonPathRoot + affType + "/" + JSONName);
      }
    }

    if (!isAction) {
      let opers = res.childNamed("Operations").val;
      if (!opers.includes("R")) {
        odmItem.readable = false;
      }
      if (!opers.includes("W")) {
        odmItem.writable = false;
      }
      addResourceType(odmItem, res);
      addResourceDetails(odmItem, res);
    }
  });

  if (USE_LOCAL_SDFREQ) {
    let defNames = Object.keys(objProplist).concat(Object.keys(objActlist));
    if (defNames.length != new Set(defNames).size) {
      /* duplicate definition names found; fall back to using global names */
      sdfReqProps.forEach (req => {
        reqList.push(objJsonPathRoot + "sdfProperty/" + req);
      });
      sdfReqActions.forEach (req => {
        reqList.push(objJsonPathRoot + "sdfAction/" + req);
      });
    } else {
      /* no duplicates; use local names */
      sdfObj.sdfRequired = sdfReqProps.concat(sdfReqActions);
    }
  }

}


/**
 * Returns true if the given LwM2M schema element has a child element
 * 'Mandatory' with value 'optional' (non-case-sensitive)
 * @param {XmlElement} lwm2mElement The LwM2M schema element
 */
function isOptional(lwm2mElement) {
  if (!lwm2mElement.childNamed("Mandatory")) {
    throw new Error("'Mandatory' element missing from:\n" + lwm2mElement);
  }
  return lwm2mElement.childNamed("Mandatory").
    val.toLowerCase().trim() === "optional";
}

/**
 * Adds "type" and/or "sdfType" SDF element(s) to the given SDF
 * Property element based on type information in the given
 * LwM2M schema element.
 * @param {Object} sdfProp The SDF property element
 * @param {XmlElement} lwm2mElement The LwM2M schema element
 */
function addResourceType(sdfProp, lwm2mElement) {
  let typeElement = lwm2mElement.childNamed("Type");
  let lwType;
  let type;
  let sdfType;
  let sdfRef;
  let unsigned = false;

  if (!typeElement || !typeElement.val) {
    debug("Warning: missing Type element or content in resource " +
      (lwm2mElement.attr && lwm2mElement.attr.ID || "unknown"));
    return; /* missing element or content */
  }

  lwType = typeElement.val.toLowerCase();

  switch (lwType) {
    case "string":
    case "boolean":
    case "integer":
      /* string, boolean, and integer are valid as such */
      type = lwType;
      break;
    case "float":
      type = "number";
      break;
    case "unsigned integer":
      type = "integer";
      unsigned = true;
      break;
    case "opaque":
      type = "string";
      sdfType = "byte-string";
      break;
    case "time":
      type = "number";
      sdfType = "unix-time";
      break;
    case "objlnk":
      sdfRef = "omatypes:objlink";
      break;
    case "corelnk":
      sdfRef = "omatypes:corelink";
      break;
    default:
      throw new Error("Unsupported LwM2M type: " + lwType);
  }

  if (lwm2mElement.childNamed("MultipleInstances").val === "Multiple") {
    /* convert multi-instance resources to SDF array values */
    sdfProp.type = "array";
    sdfProp.items = {};
    if (sdfRef) {
      sdfProp.items.sdfRef = sdfRef;
    }
    if (type) {
      sdfProp.items.type = type;
    }
    if (sdfType) {
      sdfProp.items.sdfType = sdfType;
    }
    if (unsigned) {
      sdfProp.items.minimum = 0;
    }
  } else {
    if (sdfRef) {
      sdfProp.sdfRef = sdfRef;
    }
    if (type) {
      sdfProp.type = type;
    }
    if (sdfType) {
      sdfProp.sdfType = sdfType;
    }
    if (unsigned) {
      sdfProp.minimum = 0;
    }
  }

}

/**
 * Adds "minimum", "maximum", and "unit" SDF element(s) to the given SDF
 * Property element based on information in the given LwM2M schema element.
 * For multi-instance resources the range applies to each element, so
 * it goes to "items" of the array.
 * @param {Object} sdfProp The SDF property element
 * @param {XmlElement} lwm2mElement The LwM2M schema element
 */
function addResourceDetails(sdfProp, lwm2mElement) {
  let lwUnit = lwm2mElement.valueWithPath("Units");
  let lwRange = lwm2mElement.valueWithPath("RangeEnumeration");
  let rangeTarget = (sdfProp.type === "array") ? sdfProp.items : sdfProp;

  if (lwUnit) {
    sdfProp.unit = lwUnit;
  }

  if (lwRange) {
    if (lwRange.includes("..")) {
      let limits = lwRange.split("..");
      let min = JSON.parse(limits[0]);
      let max = JSON.parse(limits[1]);
      if (lwm2mElement.valueWithPath("Type") == "String") {
        rangeTarget.minLength = min;
        rangeTarget.maxLength = max;
      } else {
        rangeTarget.minimum = min;
        rangeTarget.maximum = max;
      }
    }
    /* TODO: handle other range types */
  }

}