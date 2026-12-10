const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");
const { status } = require("init");

let BrandInsert = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("Brand");
    let { name, description, imgurl } = req.body;
    if (!name || !description || !imgurl) {
      return res
        .status(400)
        .send({ success: false, message: "All Field are require*" });
    }

    let AddBrand = {
      name,
      description,
      imgurl,
      AddAt: new Date(),
    };
    let insertBrand = await collection.insertOne(AddBrand);
    if (insertBrand.acknowledged) {
      return res
        .status(200)
        .send({ success: true, message: "Brand Add successfully*" });
    }
  } catch (e) {
    return res
      .status(500)
      .send({ success: false, message: "internal server error" });
  }
};

// get Brands Data

let Brandfetch = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("Brand");
    let Brand_data = await collection.find().toArray();

    return res
      .status(200)
      .send({ success: true, message: "Brand find", Brands: Brand_data });
  } catch (e) {
    return res
      .status(500)
      .send({ success: false, message: "serve site error" });
  }
};

// delete Brand data

let DeleteBrand = async (req, res) => {
  let { brandid } = req.params;
  let db = await MongodbData();
  let collection = db.collection("Brand");

  let findedata = await collection.findOne({
    _id: ObjectId.createFromHexString(brandid),
  });
  if (!findedata) {
    return res
      .status(400)
      .send({ success: false, message: "brand not found...*" });
  }
  let deletebrand = await collection.deleteOne({
    _id: ObjectId.createFromHexString(brandid),
  });
  if (deletebrand.acknowledged) {
    return res
      .status(200)
      .send({ success: true, message: "data remove successfuly..*" });
  }
};

let UpdateBrand = async (req, res) => {
  try {
    let { _id, name, description, imgurl } = req.body;
    let db = await MongodbData();
    let collection = db.collection("Brand");
    let findBrand = await collection.findOne({
      _id: ObjectId.createFromHexString(_id),
    });
    if (!findBrand) {
      return res
        .status(400)
        .send({ success: false, message: "data not found" });
    }

    let Brand = {
      name: name ? name : findBrand.name,
      description: description ? description : findBrand.description,
      imgurl: imgurl ? imgurl : findBrand.imgurl,
    };

    let updatebrand = await collection.updateOne(
      { _id: ObjectId.createFromHexString(_id) },
      { $set: Brand },
    );
     if (updatebrand.acknowledged) {
        return res.status(200).send({ success: true, message: "data update successfuly" })
    } else {
        return res.status(200).send({ success: true, message: "no changes made" });
    }
  } catch (error) {
    console.log(error);
        return res.status(500).send({
      success: false,
      message: "Internal server error"
    });

    
  }
};

module.exports = { BrandInsert, Brandfetch, DeleteBrand,UpdateBrand};
