const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");

let Productinsert = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("Products");

    let {
      name,
      category,
      brand,
      price,
      qty,
      color,
      size,
      height,
      weight,
      description,
      isAvailable,
      reviews,
      rating,
      imgurl,
      sellerId,
    } = req.body;
    if (!name || !category || !brand || !price || !description || !imgurl) {
      return res
        .status(400)
        .send({ success: false, message: "All field are require*" });
    }

    let ProductAdd = {
      name,
      category: new ObjectId(category),
      brand: new ObjectId(brand),
      price,
      qty,
      color,
      size,
      height,
      weight,
      description,
      isAvailable,
      reviews,
      rating,
      imgurl,
      add_At: new Date().toLocaleDateString(),
      sellerId: req.user.role === "seller" ? req.user._id : sellerId,
    };
    let insertproduct = await collection.insertOne(ProductAdd);
    if (insertproduct.acknowledged) {
      return res
        .status(200)
        .send({ success: true, message: "product Add successfuly*" });
    }
  } catch (e) {
    console.log(e);
  }
};

let FetchProducts = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("Products");
    let products = await collection.find().toArray();

    return res
      .status(200)
      .send({ success: true, message: "data find", products: products });
  } catch (e) {
    console.log(e);
  }
};

let FetchSellerProduct = async (req, res) => {
  try {
    let db = await MongodbData();

    let collection = db.collection("Products");
    let sellerId = String(req.user._id);
    let sellerFilters = [{ sellerId }];
    if (ObjectId.isValid(sellerId)) {
      sellerFilters.push({ sellerId: new ObjectId(sellerId) });
    }

    let SellerProduct = await collection
      .find({ $or: sellerFilters })
      .toArray();

    return res
      .status(200)
      .send({ success: true, message: "data find", products: SellerProduct });
  } catch (e) {
    console.log(e);
  }
};

// search products

let SerchProducts = async (req, res) => {
  let db = await MongodbData();
  let collection = db.collection("Products");

  let { name } = req.query;

  if (!name) {
    return res
      .status(400)
      .send({ success: false, message: "serch name is required" });
  }

  const filteredUsers = await collection
    .find({
      name: { $regex: name, $options: "i" },
    })
    .toArray();

  if (filteredUsers.length === "") {
    return res
      .status(400)
      .send({ success: false, message: " data not foud data" });
  }

  return res
    .status(200)
    .send({ success: true, messagge: "found the data", filteredUsers });
};

// delete product

let ProductDelet = async (req, res) => {
  try {
    let { productid } = req.params;
    if (!ObjectId.isValid(productid)) {
      return res
        .status(400)
        .send({ success: false, message: "Invalid product id" });
    }

    let db = await MongodbData();
    let collection = db.collection("Products");
    let productfind = await collection.findOne({
      _id: ObjectId.createFromHexString(productid),
    });

    if (!productfind) {
      return res
        .status(404)
        .send({ success: false, message: "product not found..*" });
    }

    if (
      req.user.role === "seller" &&
      String(productfind.sellerId) !== String(req.user._id)
    ) {
      return res
        .status(403)
        .send({ success: false, message: "You can only delete your own products" });
    }

    let deleteFilter = { _id: ObjectId.createFromHexString(productid) };
    if (req.user.role === "seller") {
      deleteFilter.sellerId = productfind.sellerId;
    }
    let deletproduct = await collection.deleteOne(deleteFilter);
    if (deletproduct.acknowledged && deletproduct.deletedCount === 1) {
      return res
        .status(200)
        .send({ success: true, message: "product deleted successfuly..*" });
    }
    return res
      .status(500)
      .send({ success: false, message: "Unable to delete product" });
  } catch (error) {
    console.log(error);
    return res
      .status(500)
      .send({ success: false, message: "internal server error" });
  }
};

// Update Product

let UpdateProduct = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("Products");

    let {
      _id,
      name,
      category,
      brand,
      price,
      qty,
      color,
      size,
      height,
      weight,
      description,
      isAvailable,
      reviews,
      rating,
      imgurl,
    } = req.body;

    if (!ObjectId.isValid(_id)) {
      return res
        .status(400)
        .send({ success: false, message: "A valid product id is required" });
    }

    let findedata = await collection.findOne({
      _id: ObjectId.createFromHexString(_id),
    });
    if (!findedata) {
      return res
        .status(404)
        .send({ success: false, message: "product not found" });
    }

    if (
      req.user.role === "seller" &&
      String(findedata.sellerId) !== String(req.user._id)
    ) {
      return res
        .status(403)
        .send({ success: false, message: "You can only update your own products" });
    }

    let updateproduct = {
      name: name !== undefined ? name : findedata.name,
      category:
        category !== undefined && category !== ""
          ? new ObjectId(category)
          : findedata.category,
      brand:
        brand !== undefined && brand !== ""
          ? new ObjectId(brand)
          : findedata.brand,
      price: price !== undefined ? price : findedata.price,
      // Inventory quantities are changed only by reservation, restore, and
      // order lifecycle operations; product detail edits cannot overwrite stock.
      color: color !== undefined ? color : findedata.color,
      size: size !== undefined ? size : findedata.size,
      height: height !== undefined ? height : findedata.height,
      weight: weight !== undefined ? weight : findedata.weight,
      description:
        description !== undefined ? description : findedata.description,
      isAvailable:
        isAvailable !== undefined ? isAvailable : findedata.isAvailable,
      reviews: reviews !== undefined ? reviews : findedata.reviews,
      rating: rating !== undefined ? rating : findedata.rating,
      imgurl: imgurl !== undefined ? imgurl : findedata.imgurl,
    };

    let updateFilter = { _id: ObjectId.createFromHexString(_id) };
    if (req.user.role === "seller") {
      updateFilter.sellerId = findedata.sellerId;
    }

    let updated = await collection.updateOne(
      updateFilter,
      { $set: updateproduct },
    );
    if (updated.acknowledged && updated.matchedCount === 1) {
      return res
        .status(200)
        .send({ success: true, message: "data update successfuly" });
    } else {
      return res
        .status(500)
        .send({ success: false, message: "Unable to update product" });
    }
  } catch (error) {
    return res
      .status(500)
      .send({ success: false, message: "internal server error" });
  }
};

let CategoryByproduct = async (req, res) => {
  try {
    let { categoryid } = req.params;
    let db = await MongodbData();
    let productCollection = db.collection("Products");
    let products = await productCollection
      .find({ category: ObjectId.createFromHexString(categoryid) })
      .toArray();
    if (!products) {
      return res
        .status(404)
        .send({ success: false, message: "data not found" });
    }
    return res
      .status(200)
      .send({ success: true, message: "Data found", products });
  } catch (e) {
    console.log(e);
  }
};
let BrandByproduct = async (req, res) => {
  try {
    let { brandid } = req.params;
    let db = await MongodbData();
    let productCollection = db.collection("Products");

    let products = await productCollection
      .find({ brand: ObjectId.createFromHexString(brandid) })
      .toArray();

    if (!products) {
      return res
        .status(404)
        .send({ success: false, message: "data not found" });
    }
    return res
      .status(200)
      .send({ success: true, message: "Data found", products });
  } catch (e) {
    console.log(e);
  }
};

let SingleProduct = async (req, res) => {
  try {
    const db = await MongodbData();
    const { id } = req.params;

    const product = await db
      .collection("Products")
      .aggregate([
        {
          $match: {
            _id: new ObjectId(id),
          },
        },

        // CATEGORY JOIN
        {
          $lookup: {
            from: "category",
            localField: "category",
            foreignField: "_id",
            as: "category",
          },
        },

        // convert array -> object
        {
          $unwind: {
            path: "$category",
            preserveNullAndEmptyArrays: true,
          },
        },

        // BRAND JOIN
        {
          $lookup: {
            from: "Brand",
            localField: "brand",
            foreignField: "_id",
            as: "brand",
          },
        },

        // convert array -> object
        {
          $unwind: {
            path: "$brand",
            preserveNullAndEmptyArrays: true,
          },
        },

        // OPTIONAL: clean output (recommended)
        {
          $project: {
            name: 1,
            price: 1,
            qty: 1,
            color: 1,
            size: 1,
            height: 1,
            weight: 1,
            description: 1,
            isAvailable: 1,
            reviews: 1,
            rating: 1,
            imgurl: 1,
            add_At: 1,
            category: 1, // full category object
            brand: 1, // full brand object
          },
        },
      ])
      .toArray();

    if (!product.length) {
      return res.status(404).send({
        success: false,
        message: "Product not found",
      });
    }

    return res.status(200).send({
      success: true,
      product: product[0],
    });
  } catch (error) {
    console.log(error);
    return res.status(500).send({
      success: false,
      message: error.message,
    });
  }
};

module.exports = {
  Productinsert,
  FetchProducts,
  SerchProducts,
  ProductDelet,
  UpdateProduct,
  CategoryByproduct,
  BrandByproduct,
  SingleProduct,
  FetchSellerProduct,
};
